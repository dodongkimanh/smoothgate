package com.smitgate.connector.ads;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.smitgate.campaign.DraftTargetingParser;
import com.smitgate.config.SystemSettingRepository;
import com.smitgate.connector.pos.OrderRepository;
import com.smitgate.connector.pos.OrderStatusClassifier;
import com.smitgate.datasource.DataSource;
import com.smitgate.datasource.DataSourceRepository;
import com.smitgate.datasource.DataSourceService;
import com.smitgate.datasource.SyncState;
import com.smitgate.datasource.SyncStateRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.util.UriComponentsBuilder;
import reactor.core.publisher.Mono;

import java.math.BigDecimal;
import java.net.URI;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Slf4j
@Service
@RequiredArgsConstructor
public class MetaAdsConnector implements AdsConnector {

    private static final String GRAPH_BASE = "https://graph.facebook.com";

    private final WebClient.Builder webClientBuilder;
    private final DataSourceService dataSourceService;
    private final DataSourceRepository dataSourceRepository;
    private final AdAccountRepository adAccountRepository;
    private final CampaignRepository campaignRepository;
    private final AdsMetricsDailyRepository metricsRepository;
    private final SyncStateRepository syncStateRepository;
    private final SystemSettingRepository systemSettingRepository;
    private final OrderRepository orderRepository;
    private final ObjectMapper objectMapper;

    // Fallback values from application.yml (used if DB settings not configured)
    @Value("${app.facebook.app-id}")
    private String defaultAppId;

    @Value("${app.facebook.app-secret}")
    private String defaultAppSecret;

    @Value("${app.facebook.redirect-uri}")
    private String defaultRedirectUri;

    @Value("${app.facebook.api-version}")
    private String apiVersion;

    @Value("${app.sync.ads.max-rows-per-account:5000}")
    private int maxRowsPerAccount;

    @Value("${app.sync.ads.max-campaigns-per-account:2000}")
    private int maxCampaignsPerAccount;

    @Value("${app.sync.ads.max-raw-json-chars:8000}")
    private int maxAdsRawJsonChars;

    /** Returns effective App ID: tenant DB value only (no global fallback). */
    private String getAppId(Long tenantId) {
        return findTenantSetting(tenantId, "meta.app_id")
                .map(s -> s.getValue())
                .filter(v -> v != null && !v.isBlank() && !v.equals("your_facebook_app_id"))
                .orElse(null);
    }

    /** Returns effective App Secret: tenant DB value only (no global fallback). */
    private String getAppSecret(Long tenantId) {
        return findTenantSetting(tenantId, "meta.app_secret")
                .map(s -> s.getValue())
                .filter(v -> v != null && !v.isBlank() && !v.equals("your_facebook_app_secret"))
                .orElse(null);
    }

    private java.util.Optional<com.smitgate.config.SystemSetting> findTenantSetting(Long tenantId, String key) {
        if (tenantId == null) return java.util.Optional.empty();
        String tenantKey = "tenant." + tenantId + "." + key;
        return systemSettingRepository.findById(tenantKey);
    }

    /**
     * Redirect URI must be deterministic in production.
     * We intentionally do NOT read it from DB to avoid stale localhost values
     * breaking OAuth after deployments.
     */
    private String getRedirectUri() {
        return defaultRedirectUri;
    }

    public String getEffectiveRedirectUri() {
        return getRedirectUri();
    }

    @Override
    public String getAuthorizationUrl(Long tenantId) {
        String effectiveAppId = getAppId(tenantId);
        if (effectiveAppId == null || effectiveAppId.isBlank() || effectiveAppId.equals("your_facebook_app_id")) {
                throw new IllegalStateException(
                    "Tenant hiện tại chưa cấu hình Meta App. Vào Cài đặt → Meta Ads để nhập App ID và App Secret của chính tenant này.");
        }

        assertMetaAppIsUsable(tenantId);

        return UriComponentsBuilder
                .fromUriString("https://www.facebook.com/" + apiVersion + "/dialog/oauth")
                .queryParam("client_id", effectiveAppId)
                .queryParam("redirect_uri", getRedirectUri())
                // page_events: send paid orders back to Meta as Purchase events (MetaPurchaseEventService).
                .queryParam("scope", "ads_read,ads_management,read_insights,pages_show_list,page_events")
                .queryParam("state", tenantId.toString())
                .build().toUriString();
    }

    @Override
    public Long handleCallback(Long tenantId, String code) {
        // Step 1: Exchange code for token (external HTTP call — NO transaction held)
        URI tokenUri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/oauth/access_token")
                .queryParam("client_id", getAppId(tenantId))
                .queryParam("client_secret", getAppSecret(tenantId))
                .queryParam("redirect_uri", getRedirectUri())
                .queryParam("code", code)
                .build().toUri();

        JsonNode tokenResponse = webClientBuilder.build()
                .get()
                .uri(tokenUri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException(
                                        "Không thể lấy Meta access token: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        if (tokenResponse == null || !tokenResponse.has("access_token")) {
            throw new RuntimeException("Meta OAuth thất bại: không nhận được access token");
        }

        String accessToken = tokenResponse.get("access_token").asText();

        // Step 2: Fetch the connected Facebook user's name/picture so the UI can show
        // which account is connected (OAuth tokens carry no human-readable identity on their own).
        String connectedAccountConfigJson = fetchConnectedAccountConfigJson(accessToken);

        // Step 3: Persist token to DB (short transaction, connection held only for DB ops)
        return persistOAuthToken(tenantId, accessToken, connectedAccountConfigJson);
    }

    private String fetchConnectedAccountConfigJson(String accessToken) {
        try {
            URI meUri = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/me")
                    .queryParam("fields", "id,name,picture.type(large)")
                    .queryParam("access_token", accessToken)
                    .build().toUri();

            JsonNode me = webClientBuilder.build()
                    .get()
                    .uri(meUri)
                    .retrieve()
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(15));

            if (me == null) {
                return null;
            }

            Map<String, Object> config = new HashMap<>();
            config.put("facebookUserId", me.path("id").asText(""));
            config.put("facebookUserName", me.path("name").asText(""));
            config.put("facebookUserPicture", me.path("picture").path("data").path("url").asText(""));
            return objectMapper.writeValueAsString(config);
        } catch (Exception e) {
            log.warn("Could not fetch connected Facebook user info: {}", e.getMessage());
            return null;
        }
    }

    protected Long persistOAuthToken(Long tenantId, String accessToken, String configJson) {
        // Keep DB work short. DataSourceService methods are transactional individually,
        // so the external HTTP token exchange is never part of a DB transaction.
        DataSource existing = dataSourceRepository.findByTenantId(tenantId).stream()
                .filter(ds -> ds.getType() == DataSource.Type.META_ADS)
                .findFirst().orElse(null);

        if (existing != null) {
            dataSourceService.updateSecret(tenantId, existing.getId(), accessToken);
            if (configJson != null) {
                dataSourceService.updateConfigJson(tenantId, existing.getId(), configJson);
            }
            dataSourceService.activate(tenantId, existing.getId());
            return existing.getId();
        } else {
            DataSource ds = dataSourceService.create(
                    tenantId, DataSource.Type.META_ADS, "Meta Ads", configJson, accessToken);
            dataSourceService.activate(tenantId, ds.getId());
            return ds.getId();
        }
    }

    @Override
    public List<Map<String, Object>> listAdAccounts(Long tenantId, Long dataSourceId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/me/adaccounts")
                .queryParam("fields", "id,name,account_status,currency,timezone_name")
                .queryParam("access_token", token)
                .queryParam("limit", "100")
                .build().toUri();

        JsonNode response = webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new IllegalArgumentException(
                                        "Lỗi lấy danh sách tài khoản quảng cáo: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        List<Map<String, Object>> accounts = new ArrayList<>();
        if (response != null && response.has("data")) {
            for (JsonNode acc : response.get("data")) {
                accounts.add(Map.of(
                        "id", acc.path("id").asText(),
                        "name", acc.path("name").asText(""),
                        "status", acc.path("account_status").asInt(0),
                        "currency", acc.path("currency").asText("VND"),
                        "timezone", acc.path("timezone_name").asText("Asia/Ho_Chi_Minh")
                ));
            }
        }
        return accounts;
    }

    @Transactional
    public List<AdAccount> selectAdAccounts(Long tenantId, Long dataSourceId,
                                             List<Map<String, String>> accounts) {
        List<AdAccount> saved = new ArrayList<>();
        for (Map<String, String> accData : accounts) {
            String extId = accData.get("id");
            if (extId == null || extId.isBlank()) continue;
            AdAccount acc = adAccountRepository.findByTenantIdAndPlatformAndExternalAccountId(
                    tenantId, AdAccount.Platform.META, extId
            ).orElseGet(() -> {
                AdAccount a = new AdAccount();
                a.setTenantId(tenantId);
                a.setDataSourceId(dataSourceId);
                a.setPlatform(AdAccount.Platform.META);
                a.setExternalAccountId(extId);
                return a;
            });
            acc.setName(accData.getOrDefault("name", ""));
            saved.add(adAccountRepository.save(acc));
        }
        return saved;
    }

    /** Owning ad account ("act_...") of a Meta campaign/adset/ad, or null if Meta doesn't return one. */
    public String getObjectAccountId(Long tenantId, Long dataSourceId, String objectId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + objectId)
                .queryParam("fields", "account_id")
                .queryParam("access_token", token)
                .build().encode().toUri();
        JsonNode response = webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(15));
        String accountId = response != null ? response.path("account_id").asText("") : "";
        return accountId.isBlank() ? null : normalizeAdAccountId(accountId);
    }

    /** Reads an ad set's / campaign's daily_budget, effective_status and account_id straight from Meta. */
    public JsonNode getBudgetState(Long tenantId, Long dataSourceId, String objectId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + objectId)
                .queryParam("fields", "daily_budget,effective_status,account_id")
                .queryParam("access_token", token)
                .build().encode().toUri();
        return webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(15));
    }

    /** Meta currencies with no minor unit — amounts come back as whole units instead of cents. */
    private static final Set<String> ZERO_DECIMAL_CURRENCIES = Set.of(
            "VND", "JPY", "KRW", "IDR", "CLP", "COP", "CRC", "HUF", "ISK", "PYG", "TWD");

    /**
     * Live billing info (payment method, billing threshold, unbilled balance, next bill date)
     * for every selected Meta ad account of the tenant, keyed by externalAccountId.
     * Failures are logged per data source so one broken connection does not hide the rest.
     */
    public Map<String, Map<String, Object>> getAdAccountBilling(Long tenantId) {
        Map<Long, List<String>> idsByDataSource = new HashMap<>();
        for (AdAccount acc : adAccountRepository.findByTenantId(tenantId)) {
            if (acc.getPlatform() != AdAccount.Platform.META) continue;
            idsByDataSource.computeIfAbsent(acc.getDataSourceId(), k -> new ArrayList<>())
                    .add(normalizeAdAccountId(acc.getExternalAccountId()));
        }

        Map<String, Map<String, Object>> result = new HashMap<>();
        for (Map.Entry<Long, List<String>> entry : idsByDataSource.entrySet()) {
            String token;
            try {
                DataSource ds = dataSourceService.getByIdAndTenant(tenantId, entry.getKey());
                token = dataSourceService.decryptSecret(ds);
            } catch (Exception e) {
                log.warn("Skip billing info for dataSource {}: {}", entry.getKey(), e.getMessage());
                continue;
            }
            List<String> ids = entry.getValue();
            // Graph API multi-id lookups accept at most 50 ids per request
            for (int i = 0; i < ids.size(); i += 50) {
                List<String> chunk = ids.subList(i, Math.min(i + 50, ids.size()));
                Map<String, ObjectNode> raw = new HashMap<>();
                for (String fields : BILLING_FIELD_GROUPS) {
                    try {
                        JsonNode response = fetchByIds(token, chunk, fields);
                        if (response == null) continue;
                        response.fields().forEachRemaining(f -> {
                            if (f.getValue().isObject()) {
                                raw.computeIfAbsent(f.getKey(), k -> objectMapper.createObjectNode())
                                        .setAll((ObjectNode) f.getValue());
                            }
                        });
                    } catch (Exception e) {
                        log.warn("Meta billing fields [{}] unavailable: {}", fields, e.getMessage());
                    }
                }
                raw.forEach((accountId, node) -> result.put(accountId, parseBilling(node)));
            }
        }
        return result;
    }

    /**
     * Requested one group at a time: Meta rejects the whole request if any field is unknown or
     * not permitted for the token. The payment threshold and next bill date are not exposed by
     * the Graph API (v20.0 rejects adspaymentcycle, next_bill_date and similar as nonexisting).
     */
    private static final List<String> BILLING_FIELD_GROUPS = List.of(
            "currency,balance",
            "funding_source_details");

    private JsonNode fetchByIds(String token, List<String> ids, String fields) {
        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/")
                .queryParam("ids", String.join(",", ids))
                .queryParam("fields", fields)
                .queryParam("access_token", token)
                .build().encode().toUri();
        return webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));
    }

    private Map<String, Object> parseBilling(JsonNode acc) {
        String currency = acc.path("currency").asText("VND");
        BigDecimal divisor = ZERO_DECIMAL_CURRENCIES.contains(currency) ? BigDecimal.ONE : BigDecimal.valueOf(100);

        Map<String, Object> billing = new HashMap<>();
        billing.put("currency", currency);
        JsonNode funding = acc.path("funding_source_details");
        if (!funding.isMissingNode()) {
            billing.put("paymentMethod", funding.path("display_string").asText(""));
        }
        if (acc.has("balance")) {
            billing.put("balance", new BigDecimal(acc.path("balance").asText("0")).divide(divisor));
        }
        return billing;
    }

    @Override
    public int syncMetricsDaily(Long tenantId, Long dataSourceId, LocalDate from, LocalDate to) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);

        List<AdAccount> accounts = adAccountRepository.findByTenantIdAndDataSourceId(tenantId, dataSourceId);
        if (accounts.isEmpty()) {
            log.warn("No ad accounts selected for dataSource={}", dataSourceId);
            return 0;
        }

        int totalSynced = 0;
        String lastError = null;
        for (AdAccount account : accounts) {
            try {
                int synced = syncAccountMetrics(tenantId, account, token, from, to);
                totalSynced += synced;
                log.info("Synced {} metric rows for account={}", synced, account.getExternalAccountId());
            } catch (Exception e) {
                log.error("Error syncing metrics for account {}: {}",
                        account.getExternalAccountId(), e.getMessage());
                lastError = "Lỗi sync metrics: " + e.getMessage();
            }
        }

        SyncState syncState = syncStateRepository.findByTenantIdAndDataSourceIdAndEntity(
                tenantId, dataSourceId, SyncState.Entity.ADS_METRICS
        ).orElseGet(() -> {
            SyncState ss = new SyncState();
            ss.setTenantId(tenantId);
            ss.setDataSourceId(dataSourceId);
            ss.setEntity(SyncState.Entity.ADS_METRICS);
            return ss;
        });
        syncState.setWatermark(LocalDateTime.now());
        syncStateRepository.save(syncState);

        if (totalSynced > 0) {
            dataSourceService.markSuccess(dataSourceId);
        } else if (lastError != null) {
            dataSourceService.markError(dataSourceId, lastError);
        }
        return totalSynced;
    }

    /**
     * What the connected Facebook login allows, as Meta sees it: when it was granted, whether it is still valid,
     * and which Pages got each granular permission (e.g. page_events). Uses the app token, so it works for
     * any user who logged in through the app. Never returns the token itself.
     */
    public Map<String, Object> inspectUserToken(Long tenantId, String userToken) {
        String appId = getAppId(tenantId);
        String appSecret = getAppSecret(tenantId);
        if (appId == null || appSecret == null || userToken == null) {
            throw new IllegalStateException("Thiếu App ID/Secret hoặc chưa kết nối Meta");
        }
        URI uri = UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + apiVersion + "/debug_token")
                .queryParam("input_token", userToken)
                .queryParam("access_token", appId + "|" + appSecret)
                .build().toUri();
        JsonNode data;
        try {
            data = webClientBuilder.build().get().uri(uri).retrieve()
                    .bodyToMono(JsonNode.class).block(Duration.ofSeconds(15))
                    .path("data");
        } catch (org.springframework.web.reactive.function.client.WebClientResponseException e) {
            // The exception text contains the request URL (token and app secret) — report only Meta's message.
            String msg = e.getStatusCode().toString();
            try {
                msg = objectMapper.readTree(e.getResponseBodyAsString()).path("error").path("message").asText(msg);
            } catch (Exception ignored) {
                // keep the status
            }
            throw new IllegalStateException("Meta: " + msg);
        } catch (Exception e) {
            throw new IllegalStateException("Meta không phản hồi");
        }
        Map<String, Object> out = new java.util.LinkedHashMap<>();
        out.put("valid", data.path("is_valid").asBoolean(false));
        out.put("issuedAt", epochToVietnam(data.path("issued_at").asLong(0)));
        out.put("expiresAt", epochToVietnam(data.path("expires_at").asLong(0)));
        out.put("dataAccessExpiresAt", epochToVietnam(data.path("data_access_expires_at").asLong(0)));
        Map<String, List<String>> targets = new java.util.LinkedHashMap<>();
        for (JsonNode g : data.path("granular_scopes")) {
            List<String> ids = new ArrayList<>();
            g.path("target_ids").forEach(t -> ids.add(t.asText()));
            targets.put(g.path("scope").asText(), ids);
        }
        out.put("granularScopes", targets);
        List<String> scopes = new ArrayList<>();
        data.path("scopes").forEach(sc -> scopes.add(sc.asText()));
        out.put("scopes", scopes);
        return out;
    }

    private static String epochToVietnam(long epochSeconds) {
        if (epochSeconds <= 0) return null;
        return java.time.LocalDateTime.ofInstant(java.time.Instant.ofEpochSecond(epochSeconds),
                java.time.ZoneId.of("Asia/Ho_Chi_Minh")).toString();
    }

    private void assertMetaAppIsUsable(Long tenantId) {
        String appId = getAppId(tenantId);
        String appSecret = getAppSecret(tenantId);

        if (appId == null || appId.isBlank() || appSecret == null || appSecret.isBlank()) {
            throw new IllegalStateException("Thiếu cấu hình Meta App ID/App Secret cho tenant hiện tại.");
        }

        URI validateUri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/oauth/access_token")
                .queryParam("client_id", appId)
                .queryParam("client_secret", appSecret)
                .queryParam("grant_type", "client_credentials")
                .build().toUri();

        try {
            JsonNode node = webClientBuilder.build()
                    .get()
                    .uri(validateUri)
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new IllegalStateException(
                                            "Meta App không hợp lệ cho tenant hiện tại: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(10));

            if (node == null || !node.has("access_token")) {
                throw new IllegalStateException("Meta App không hợp lệ cho tenant hiện tại: không lấy được app access token");
            }
        } catch (Exception e) {
            throw new IllegalStateException("Meta App không khả dụng cho tenant hiện tại. Kiểm tra App ID/Secret của tenant. " + e.getMessage());
        }
    }

    private int syncAccountMetrics(Long tenantId, AdAccount account,
                                    String token, LocalDate from, LocalDate to) {
        // Build time_range as JSON - must be passed as a properly encoded query param
        String timeRange = String.format("{\"since\":\"%s\",\"until\":\"%s\"}", from, to);

        int count = 0;
        String after = "";

        while (true) {
            UriComponentsBuilder uriBuilder = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + account.getExternalAccountId() + "/insights")
                    .queryParam("fields", "campaign_id,campaign_name,spend,impressions,clicks,reach,ctr,cpc,cpm,actions")
                    .queryParam("time_range", timeRange)
                    .queryParam("level", "campaign")
                    .queryParam("time_increment", "1")
                    .queryParam("limit", "500")
                    .queryParam("access_token", token);

            if (!after.isBlank()) {
                uriBuilder.queryParam("after", after);
            }

            URI uri = uriBuilder.build().encode().toUri();

            JsonNode response = webClientBuilder.build()
                    .get()
                    .uri(uri)
                    .retrieve()
                    .onStatus(status -> status.value() == 401 || status.value() == 403,
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new IllegalArgumentException(
                                            "Meta access token hết hạn hoặc không có quyền. Kết nối lại tài khoản Meta."))))
                    .onStatus(status -> status.value() == 429,
                            res -> Mono.error(new RuntimeException("Meta API rate limit. Thử lại sau.")))
                    .onStatus(status -> status.is4xxClientError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(60));

            if (response != null && response.has("data")) {
                for (JsonNode row : response.get("data")) {
                    if (count >= maxRowsPerAccount) {
                        log.warn("Stop sync account={} due to row cap={} in one run",
                                account.getExternalAccountId(), maxRowsPerAccount);
                        return count;
                    }
                    try {
                        upsertMetric(tenantId, account, row);
                        count++;
                    } catch (Exception e) {
                        log.warn("Failed to upsert metric row: {}", e.getMessage());
                    }
                }
            }

            String nextAfter = response != null
                    ? response.path("paging").path("cursors").path("after").asText("")
                    : "";
            boolean hasNext = response != null
                    && response.path("paging").has("next")
                    && !nextAfter.isBlank();
            if (!hasNext) {
                break;
            }
            after = nextAfter;
        }

        return count;
    }

    private void upsertMetric(Long tenantId, AdAccount account, JsonNode row) {
        String extCampaignId = row.path("campaign_id").asText(null);
        String dateStr = row.path("date_start").asText(null);
        if (dateStr == null) return;
        LocalDate date = LocalDate.parse(dateStr);

        Long campaignId = null;
        if (extCampaignId != null && !extCampaignId.isBlank()) {
            Campaign campaign = campaignRepository.findByTenantIdAndPlatformAndExternalCampaignId(
                    tenantId, Campaign.Platform.META, extCampaignId
            ).orElseGet(() -> {
                Campaign c = new Campaign();
                c.setTenantId(tenantId);
                c.setAdAccountId(account.getId());
                c.setPlatform(Campaign.Platform.META);
                c.setExternalCampaignId(extCampaignId);
                c.setName(row.path("campaign_name").asText(""));
                c.setStatus("ACTIVE");
                return campaignRepository.save(c);
            });
            campaignId = campaign.getId();
        }

        AdsMetricsDaily metric = metricsRepository
                .findByTenantIdAndPlatformAndAdAccountIdAndCampaignIdAndDate(
                        tenantId, AdsMetricsDaily.Platform.META, account.getId(), campaignId, date)
                .orElseGet(() -> {
                    AdsMetricsDaily m = new AdsMetricsDaily();
                    m.setTenantId(tenantId);
                    m.setPlatform(AdsMetricsDaily.Platform.META);
                    m.setAdAccountId(account.getId());
                    m.setDate(date);
                    return m;
                });

        metric.setCampaignId(campaignId);
        metric.setSpend(parseDecimal(row, "spend"));
        metric.setImpressions(parseLong(row, "impressions"));
        metric.setClicks(parseLong(row, "clicks"));
        metric.setReach(parseLong(row, "reach"));
        metric.setCtr(parseDecimal(row, "ctr"));
        metric.setCpc(parseDecimal(row, "cpc"));
        metric.setCpm(parseDecimal(row, "cpm"));

        // Extract messageContacts from campaign-level actions (deduplicated by Meta)
        // Using messaging_first_reply: counts unique people who actually REPLIED to messages
        JsonNode actions = row.path("actions");
        if (actions != null && actions.isArray()) {
            long msgContacts = 0;
            for (JsonNode action : actions) {
                String actionType = action.path("action_type").asText("");
                if ("onsite_conversion.messaging_first_reply".equalsIgnoreCase(actionType)) {
                    msgContacts += action.path("value").asLong(0L);
                }
            }
            metric.setMessageContacts(msgContacts);
        }
        String raw = row.toString();
        if (raw.length() > maxAdsRawJsonChars) {
            raw = raw.substring(0, maxAdsRawJsonChars);
        }
        metric.setRawJson(raw);
        metricsRepository.save(metric);
    }

    private BigDecimal parseDecimal(JsonNode node, String field) {
        try {
            return node.has(field) && !node.get(field).isNull()
                    ? new BigDecimal(node.get(field).asText()) : BigDecimal.ZERO;
        } catch (NumberFormatException e) { return BigDecimal.ZERO; }
    }

    private Long parseLong(JsonNode node, String field) {
        return node.has(field) && !node.get(field).isNull() ? node.get(field).asLong() : 0L;
    }

    public List<Map<String, Object>> listCampaignHierarchy(Long tenantId, Long dataSourceId, String adAccountId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);
        List<Map<String, Object>> campaigns = new ArrayList<>();
        Set<String> seenCampaignIds = new HashSet<>();
        String after = null;

        while (true) {
            UriComponentsBuilder uriBuilder = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/campaigns")
                    .queryParam("fields", "id,name,status,effective_status")
                    .queryParam("limit", "200")
                    .queryParam("access_token", token);
            if (after != null && !after.isBlank()) {
                uriBuilder.queryParam("after", after);
            }

            URI uri = uriBuilder.build().encode().toUri();
            JsonNode response = webClientBuilder.build()
                    .get()
                    .uri(uri)
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi lấy chiến dịch: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(30));

            JsonNode dataNode = response != null ? response.get("data") : null;
            if (dataNode == null || !dataNode.isArray() || dataNode.isEmpty()) {
                break;
            }

            for (JsonNode row : dataNode) {
                String campaignId = row.path("id").asText("");
                if (campaignId.isBlank() || !seenCampaignIds.add(campaignId)) {
                    continue;
                }
                Map<String, Object> item = new HashMap<>();
                item.put("id", campaignId);
                item.put("name", row.path("name").asText(""));
                item.put("status", row.path("effective_status").asText(row.path("status").asText("UNKNOWN")));
                item.put("configuredStatus", row.path("status").asText(""));
                item.put("adAccountId", normalizedAccountId);
                campaigns.add(item);

                if (campaigns.size() >= maxCampaignsPerAccount) {
                    log.warn("Stop listing campaigns for account {} because cap {} reached",
                            normalizedAccountId, maxCampaignsPerAccount);
                    return campaigns;
                }
            }

            String nextAfter = response.path("paging").path("cursors").path("after").asText("");
            boolean hasNext = response.path("paging").has("next") && !nextAfter.isBlank();
            if (!hasNext) {
                break;
            }
            after = nextAfter;
        }

        return campaigns;
    }

    public List<Map<String, Object>> listAdSetHierarchy(Long tenantId, Long dataSourceId,
                                                         String adAccountId, String campaignId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/adsets")
                .queryParam("fields", "id,name,status,effective_status,campaign_id,campaign{name,daily_budget,lifetime_budget},daily_budget,lifetime_budget")
                .queryParam("limit", "200")
                .queryParam("access_token", token)
                .build().encode().toUri();

        JsonNode response = webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi lấy nhóm quảng cáo: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        List<Map<String, Object>> adSets = new ArrayList<>();
        if (response != null && response.has("data") && response.get("data").isArray()) {
            for (JsonNode row : response.get("data")) {
                String rowCampaignId = row.path("campaign_id").asText("");
                if (campaignId != null && !campaignId.isBlank() && !campaignId.equals(rowCampaignId)) {
                    continue;
                }
                Map<String, Object> item = new HashMap<>();
                item.put("id", row.path("id").asText(""));
                item.put("name", row.path("name").asText(""));
                item.put("status", row.path("effective_status").asText(row.path("status").asText("UNKNOWN")));
                item.put("configuredStatus", row.path("status").asText(""));
                item.put("campaignId", rowCampaignId);
                item.put("campaignName", row.path("campaign").path("name").asText(""));
                item.put("budget", parseBudget(row.path("daily_budget"), row.path("lifetime_budget"),
                        row.path("campaign").path("daily_budget"), row.path("campaign").path("lifetime_budget")));
                item.put("budgetSource", budgetSource(row));
                item.put("adAccountId", normalizedAccountId);
                adSets.add(item);
            }
        }
        return adSets;
    }

    public List<Map<String, Object>> listAdHierarchy(Long tenantId, Long dataSourceId,
                                                      String adAccountId, String campaignId, String adSetId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/ads")
                .queryParam("fields", "id,name,status,effective_status,adset_id,adset{name,campaign_id}")
                .queryParam("limit", "300")
                .queryParam("access_token", token)
                .build().encode().toUri();

        JsonNode response = webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi lấy quảng cáo: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        List<Map<String, Object>> ads = new ArrayList<>();
        if (response != null && response.has("data") && response.get("data").isArray()) {
            for (JsonNode row : response.get("data")) {
                String rowAdSetId = row.path("adset_id").asText("");
                String rowCampaignId = row.path("adset").path("campaign_id").asText("");

                if (campaignId != null && !campaignId.isBlank() && !campaignId.equals(rowCampaignId)) {
                    continue;
                }
                if (adSetId != null && !adSetId.isBlank() && !adSetId.equals(rowAdSetId)) {
                    continue;
                }

                Map<String, Object> item = new HashMap<>();
                item.put("id", row.path("id").asText(""));
                item.put("name", row.path("name").asText(""));
                item.put("status", row.path("effective_status").asText(row.path("status").asText("UNKNOWN")));
                item.put("configuredStatus", row.path("status").asText(""));
                item.put("adSetId", rowAdSetId);
                item.put("adSetName", row.path("adset").path("name").asText(""));
                item.put("campaignId", rowCampaignId);
                item.put("adAccountId", normalizedAccountId);
                ads.add(item);
            }
        }
        return ads;
    }

    public List<Map<String, Object>> listAdPerformance(
            Long tenantId,
            Long dataSourceId,
            String adAccountId,
            LocalDate from,
            LocalDate to,
            String campaignId,
            String adSetId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);
        String strippedAccountId = normalizedAccountId.startsWith("act_")
            ? normalizedAccountId.substring(4)
            : normalizedAccountId;
        // DB may store externalAccountId with or without "act_" prefix – try both
        String adAccountName = adAccountRepository
            .findByTenantIdAndPlatformAndExternalAccountId(tenantId, AdAccount.Platform.META, normalizedAccountId)
            .or(() -> adAccountRepository.findByTenantIdAndPlatformAndExternalAccountId(tenantId, AdAccount.Platform.META, strippedAccountId))
            .map(AdAccount::getName)
            .filter(n -> n != null && !n.isBlank())
            .orElse(normalizedAccountId);

        LocalDate safeFrom = from != null ? from : LocalDate.now();
        LocalDate safeTo = to != null ? to : safeFrom;
        if (safeTo.isBefore(safeFrom)) {
            LocalDate tmp = safeFrom;
            safeFrom = safeTo;
            safeTo = tmp;
        }

        String insightsField = String.format(
            "insights.time_range({'since':'%s','until':'%s'}){spend,impressions,clicks,reach,cpc,cpm,actions,cost_per_action_type,action_values}",
            safeFrom,
            safeTo
        );

        String fields = String.join(",",
                "id",
                "name",
                "created_time",
                "status",
                "effective_status",
                "creative{thumbnail_url,effective_object_story_id}",
                "adset{id,name,campaign_id,campaign{name,daily_budget,lifetime_budget},daily_budget,lifetime_budget,effective_status}",
                insightsField
        );

        List<Map<String, Object>> rows = new ArrayList<>();
        String after = null;
        while (true) {
            UriComponentsBuilder uriBuilder = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/ads")
                    .queryParam("fields", fields)
                    .queryParam("limit", "200")
                    .queryParam("access_token", token);
            if (after != null && !after.isBlank()) {
                uriBuilder.queryParam("after", after);
            }

            URI uri = uriBuilder.build().encode().toUri();
            JsonNode response = webClientBuilder.build()
                    .get()
                    .uri(uri)
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi lấy hiệu suất quảng cáo: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(60));

            JsonNode dataNode = response != null ? response.path("data") : null;
            if (dataNode == null || !dataNode.isArray() || dataNode.isEmpty()) {
                break;
            }

            for (JsonNode ad : dataNode) {
                JsonNode adset = ad.path("adset");
                String rowAdSetId = adset.path("id").asText("");
                String rowCampaignId = adset.path("campaign_id").asText("");

                if (campaignId != null && !campaignId.isBlank() && !campaignId.equals(rowCampaignId)) {
                    continue;
                }
                if (adSetId != null && !adSetId.isBlank() && !adSetId.equals(rowAdSetId)) {
                    continue;
                }

                JsonNode insightsRow = ad.path("insights").path("data").isArray() && !ad.path("insights").path("data").isEmpty()
                        ? ad.path("insights").path("data").get(0)
                        : null;

                BigDecimal spend = parseInsightDecimal(insightsRow, "spend");
                long impressions = parseInsightLong(insightsRow, "impressions");
                long clicks = parseInsightLong(insightsRow, "clicks");
                long reach = parseInsightLong(insightsRow, "reach");
                BigDecimal cpc = parseInsightDecimal(insightsRow, "cpc");
                BigDecimal cpm = parseInsightDecimal(insightsRow, "cpm");

                JsonNode actions = insightsRow != null ? insightsRow.path("actions") : null;
                JsonNode actionValues = insightsRow != null ? insightsRow.path("action_values") : null;
                JsonNode costPerActions = insightsRow != null ? insightsRow.path("cost_per_action_type") : null;

                BigDecimal comments = sumActionValues(actions, "comment", "post_comment");
                BigDecimal messageContacts = sumActionValues(actions,
                        "onsite_conversion.messaging_first_reply");

                BigDecimal leadPhones = maxActionValues(actions, "lead", "onsite_conversion.lead_grouped", "leadgen_grouped");
                // Meta-reported purchase value (from Pixel/CAPI) — stored separately for reference.
                // Do NOT use as "sales" — that column must only show POS-verified revenue
                // to avoid "ghost revenue" when Meta reports purchases but POS has 0 matching orders.
                BigDecimal metaPurchaseValue = sumActionValuesByContains(actionValues, "purchase");

                BigDecimal costPerResult = firstActionValue(costPerActions,
                        "onsite_conversion.messaging_first_reply",
                        "landing_page_view",
                        "link_click");
                if (costPerResult.compareTo(BigDecimal.ZERO) <= 0) {
                    costPerResult = cpc;
                }

                Map<String, Object> item = new HashMap<>();
                item.put("adId", ad.path("id").asText(""));
                item.put("adName", ad.path("name").asText(""));
                item.put("thumbnailUrl", ad.path("creative").path("thumbnail_url").asText(""));
                item.put("postId", extractPostId(ad.path("creative").path("effective_object_story_id").asText("")));
                item.put("dataSourceId", dataSourceId);
                item.put("adAccountId", normalizedAccountId);
                item.put("adAccountName", adAccountName);
                item.put("createdDate", ad.path("created_time").asText(""));
                item.put("delivery", ad.path("effective_status").asText(ad.path("status").asText("UNKNOWN")));
                item.put("configuredStatus", ad.path("status").asText(""));
                item.put("campaignId", rowCampaignId);
                item.put("campaignName", adset.path("campaign").path("name").asText(""));
                item.put("adSetId", rowAdSetId);
                item.put("adSetName", adset.path("name").asText(""));
                item.put("adSetStatus", adset.path("effective_status").asText(""));
                item.put("budget", parseBudget(
                        adset.path("daily_budget"), adset.path("lifetime_budget"),
                        adset.path("campaign").path("daily_budget"), adset.path("campaign").path("lifetime_budget")));
                item.put("budgetSource", budgetSource(adset));
                item.put("comments", comments);
                item.put("messageContacts", messageContacts);
                item.put("costPerResult", costPerResult);
                item.put("averageCost", cpm);
                item.put("phoneCount", 0L);
                item.put("sales", BigDecimal.ZERO);
                item.put("metaPurchaseValue", metaPurchaseValue);
                item.put("spend", spend);
                item.put("impressions", impressions);
                item.put("clicks", clicks);
                item.put("reach", reach);
                item.put("cpc", cpc);
                item.put("cpm", cpm);
                rows.add(item);
            }

            String nextAfter = response.path("paging").path("cursors").path("after").asText("");
            boolean hasNext = response.path("paging").has("next") && !nextAfter.isBlank();
            if (!hasNext) {
                break;
            }
            after = nextAfter;
        }

        enrichWithPosOrderMetrics(tenantId, safeFrom, safeTo, rows);

        return rows;
    }

    /** Phones, orders and revenue per ad from Smoothgate's own orders (no Meta call). */
    public void enrichWithPosOrderMetrics(
            Long tenantId,
            LocalDate from,
            LocalDate to,
            List<Map<String, Object>> rows) {
        if (rows == null || rows.isEmpty()) {
            return;
        }

        List<String> clickIds = rows.stream()
                .map(r -> String.valueOf(r.getOrDefault("adId", "")).trim())
                .filter(id -> !id.isBlank() && !"null".equalsIgnoreCase(id))
                .distinct()
                .toList();

        if (clickIds.isEmpty()) {
            return;
        }

        LocalDateTime fromDateTime = from.atStartOfDay();
        LocalDateTime toDateTime = to.atTime(LocalTime.MAX);

        Map<String, BigDecimal> revenueByClickId = new HashMap<>();
        Map<String, Long> orderCountByClickId = new HashMap<>();
        Map<String, BigDecimal> shippingFeeByClickId = new HashMap<>();
        Map<String, Long> profitOrderCountByClickId = new HashMap<>();
        for (Object[] row : orderRepository.aggregateRevenueAndOrderCountByClickIds(
                tenantId,
                clickIds,
                fromDateTime,
                toDateTime,
                OrderStatusClassifier.validStatusesForAggregation())) {
            String clickId = row[0] != null ? row[0].toString() : "";
            if (clickId.isBlank()) {
                continue;
            }
            orderCountByClickId.put(clickId, toLong(row[1]));
            revenueByClickId.put(clickId, toDecimal(row[2]));
            shippingFeeByClickId.put(clickId, toDecimal(row[3]));
            profitOrderCountByClickId.put(clickId, toLong(row[4]));
        }

        Map<String, Long> phoneCountByClickId = new HashMap<>();
        for (Object[] row : orderRepository.aggregateDistinctPhonesByClickIds(
                tenantId,
                clickIds,
                fromDateTime,
                toDateTime,
                OrderStatusClassifier.leadStatusesForAggregation())) {
            String clickId = row[0] != null ? row[0].toString() : "";
            if (clickId.isBlank()) {
                continue;
            }
            phoneCountByClickId.put(clickId, toLong(row[1]));
        }

        for (Map<String, Object> item : rows) {
            String clickId = String.valueOf(item.getOrDefault("adId", "")).trim();
            long orderCount = orderCountByClickId.getOrDefault(clickId, 0L);
            long phoneCount = phoneCountByClickId.getOrDefault(clickId, 0L);

            if (orderCount > 0) {
                BigDecimal revenue = revenueByClickId.getOrDefault(clickId, BigDecimal.ZERO);
                BigDecimal shippingFee = shippingFeeByClickId.getOrDefault(clickId, BigDecimal.ZERO);
                long profitOrderCount = profitOrderCountByClickId.getOrDefault(clickId, 0L);
                item.put("sales", revenue);
                item.put("orderProfit", shippingFee);
                item.put("orderCount", orderCount);
                item.put("profitOrderCount", profitOrderCount);
            }
            item.put("phoneCount", phoneCount);
        }
    }

    /**
     * Per-day breakdown for a single ad, for the "chart" popup on the ads table.
     * Returns raw counters only (spend/impressions/clicks/reach/comments/messageContacts/
     * phoneCount/orderCount/sales/orderProfit/profitOrderCount) — derived metrics (CPM, CTR,
     * tần suất, chi phí/tin nhắn, chi phí/SĐT, tỷ lệ ra SĐT, lợi nhuận sau QC) are computed by
     * the frontend with the exact same formulas already used for the main ads table.
     */
    public List<Map<String, Object>> getAdDailyMetrics(
            Long tenantId,
            Long dataSourceId,
            String adId,
            LocalDate from,
            LocalDate to) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);

        LocalDate safeFrom = from != null ? from : LocalDate.now().withDayOfMonth(1);
        LocalDate safeTo = to != null ? to : safeFrom;
        if (safeTo.isBefore(safeFrom)) {
            LocalDate tmp = safeFrom;
            safeFrom = safeTo;
            safeTo = tmp;
        }

        String fields = String.join(",", "spend", "impressions", "clicks", "reach", "actions", "date_start");

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + adId + "/insights")
                .queryParam("fields", fields)
                .queryParam("time_increment", "1")
                .queryParam("time_range", String.format("{'since':'%s','until':'%s'}", safeFrom, safeTo))
                .queryParam("limit", "500")
                .queryParam("access_token", token)
                .build().encode().toUri();

        JsonNode response = webClientBuilder.build()
                .get()
                .uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError() || status.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi lấy dữ liệu theo ngày: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(60));

        Map<String, Map<String, Object>> byDate = new HashMap<>();
        JsonNode dataNode = response != null ? response.path("data") : null;
        if (dataNode != null && dataNode.isArray()) {
            for (JsonNode day : dataNode) {
                String date = day.path("date_start").asText("");
                if (date.isBlank()) {
                    continue;
                }
                JsonNode actions = day.path("actions");
                Map<String, Object> item = blankDailyItem(date);
                item.put("spend", parseInsightDecimal(day, "spend"));
                item.put("impressions", parseInsightLong(day, "impressions"));
                item.put("clicks", parseInsightLong(day, "clicks"));
                item.put("reach", parseInsightLong(day, "reach"));
                item.put("comments", sumActionValues(actions, "comment", "post_comment"));
                item.put("messageContacts", sumActionValues(actions, "onsite_conversion.messaging_first_reply"));
                byDate.put(date, item);
            }
        }

        LocalDateTime fromDateTime = safeFrom.atStartOfDay();
        LocalDateTime toDateTime = safeTo.atTime(LocalTime.MAX);

        for (Object[] row : orderRepository.aggregateDailyRevenueAndOrderCountByClickId(
                tenantId, adId, fromDateTime, toDateTime, OrderStatusClassifier.validStatusesForAggregation())) {
            String date = row[0] != null ? row[0].toString() : "";
            if (date.isBlank()) {
                continue;
            }
            Map<String, Object> item = byDate.computeIfAbsent(date, this::blankDailyItem);
            item.put("orderCount", toLong(row[1]));
            item.put("sales", toDecimal(row[2]));
            item.put("orderProfit", toDecimal(row[3]));
            item.put("profitOrderCount", toLong(row[4]));
        }

        for (Object[] row : orderRepository.aggregateDailyDistinctPhonesByClickId(
                tenantId, adId, fromDateTime, toDateTime, OrderStatusClassifier.leadStatusesForAggregation())) {
            String date = row[0] != null ? row[0].toString() : "";
            if (date.isBlank()) {
                continue;
            }
            Map<String, Object> item = byDate.computeIfAbsent(date, this::blankDailyItem);
            item.put("phoneCount", toLong(row[1]));
        }

        List<Map<String, Object>> result = new ArrayList<>(byDate.values());
        result.sort((a, b) -> String.valueOf(a.get("date")).compareTo(String.valueOf(b.get("date"))));
        return result;
    }

    private Map<String, Object> blankDailyItem(Object date) {
        Map<String, Object> item = new HashMap<>();
        item.put("date", date);
        item.put("spend", BigDecimal.ZERO);
        item.put("impressions", 0L);
        item.put("clicks", 0L);
        item.put("reach", 0L);
        item.put("comments", BigDecimal.ZERO);
        item.put("messageContacts", BigDecimal.ZERO);
        item.put("phoneCount", 0L);
        item.put("orderCount", 0L);
        item.put("sales", BigDecimal.ZERO);
        item.put("orderProfit", BigDecimal.ZERO);
        item.put("profitOrderCount", 0L);
        return item;
    }

    /** Meta's effective_object_story_id is formatted as "{pageId}_{postId}" — we only want the postId. */
    private String extractPostId(String objectStoryId) {
        if (objectStoryId == null || objectStoryId.isBlank()) {
            return "";
        }
        int underscoreIdx = objectStoryId.lastIndexOf('_');
        return underscoreIdx >= 0 ? objectStoryId.substring(underscoreIdx + 1) : objectStoryId;
    }

    private long toLong(Object value) {
        if (value == null) {
            return 0L;
        }
        if (value instanceof Number n) {
            return n.longValue();
        }
        try {
            return Long.parseLong(value.toString());
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private BigDecimal parseInsightDecimal(JsonNode node, String field) {
        if (node == null || node.isMissingNode()) {
            return BigDecimal.ZERO;
        }
        try {
            String raw = node.path(field).asText("0");
            if (raw == null || raw.isBlank()) {
                return BigDecimal.ZERO;
            }
            return new BigDecimal(raw);
        } catch (Exception ignored) {
            return BigDecimal.ZERO;
        }
    }

    private long parseInsightLong(JsonNode node, String field) {
        if (node == null || node.isMissingNode()) {
            return 0L;
        }
        try {
            return node.path(field).asLong(0L);
        } catch (Exception ignored) {
            return 0L;
        }
    }

    /**
     * Ad sets under a Campaign Budget Optimization (CBO) campaign have no daily_budget/
     * lifetime_budget of their own — the budget lives on the parent campaign instead.
     */
    private BigDecimal parseBudget(
            JsonNode adSetDailyBudget, JsonNode adSetLifetimeBudget,
            JsonNode campaignDailyBudget, JsonNode campaignLifetimeBudget) {
        String raw = adSetDailyBudget.asText("");
        if (raw == null || raw.isBlank()) {
            raw = adSetLifetimeBudget.asText("");
        }
        if ((raw == null || raw.isBlank()) && campaignDailyBudget != null) {
            raw = campaignDailyBudget.asText("");
        }
        if ((raw == null || raw.isBlank()) && campaignLifetimeBudget != null) {
            raw = campaignLifetimeBudget.asText("0");
        }
        try {
            return new BigDecimal(raw == null || raw.isBlank() ? "0" : raw);
        } catch (Exception ignored) {
            return BigDecimal.ZERO;
        }
    }

    /**
     * Where the row's budget comes from, mirroring parseBudget's precedence, so the UI can sum
     * each budget once (CBO budgets are shared by every ad set in the campaign) and only daily ones.
     */
    private String budgetSource(JsonNode adset) {
        JsonNode campaign = adset.path("campaign");
        if (!adset.path("daily_budget").asText("").isBlank()) return "ADSET_DAILY";
        if (!adset.path("lifetime_budget").asText("").isBlank()) return "ADSET_LIFETIME";
        if (!campaign.path("daily_budget").asText("").isBlank()) return "CAMPAIGN_DAILY";
        if (!campaign.path("lifetime_budget").asText("").isBlank()) return "CAMPAIGN_LIFETIME";
        return "NONE";
    }

    private BigDecimal sumActionValues(JsonNode actions, String... actionTypes) {
        if (actions == null || !actions.isArray()) {
            return BigDecimal.ZERO;
        }
        BigDecimal total = BigDecimal.ZERO;
        for (JsonNode action : actions) {
            String type = action.path("action_type").asText("");
            for (String expected : actionTypes) {
                if (expected.equalsIgnoreCase(type)) {
                    total = total.add(toDecimal(action.path("value").asText("0")));
                    break;
                }
            }
        }
        return total;
    }

    private BigDecimal sumActionValuesByContains(JsonNode actions, String keyword) {
        if (actions == null || !actions.isArray()) {
            return BigDecimal.ZERO;
        }
        BigDecimal total = BigDecimal.ZERO;
        for (JsonNode action : actions) {
            String type = action.path("action_type").asText("").toLowerCase();
            if (type.contains(keyword.toLowerCase())) {
                total = total.add(toDecimal(action.path("value").asText("0")));
            }
        }
        return total;
    }

    /**
     * Return the MAX single value among matching action types (avoids double-counting
     * when Meta returns both a total type and a subset type in the same actions array).
     */
    private BigDecimal maxActionValues(JsonNode actions, String... actionTypes) {
        if (actions == null || !actions.isArray()) {
            return BigDecimal.ZERO;
        }
        BigDecimal max = BigDecimal.ZERO;
        for (JsonNode action : actions) {
            String type = action.path("action_type").asText("");
            for (String expected : actionTypes) {
                if (expected.equalsIgnoreCase(type)) {
                    BigDecimal val = toDecimal(action.path("value").asText("0"));
                    if (val.compareTo(max) > 0) {
                        max = val;
                    }
                    break;
                }
            }
        }
        return max;
    }

    private BigDecimal firstActionValue(JsonNode actions, String... actionTypes) {
        if (actions == null || !actions.isArray()) {
            return BigDecimal.ZERO;
        }
        for (String expected : actionTypes) {
            for (JsonNode action : actions) {
                String type = action.path("action_type").asText("");
                if (expected.equalsIgnoreCase(type)) {
                    return toDecimal(action.path("value").asText("0"));
                }
            }
        }
        return BigDecimal.ZERO;
    }

    private BigDecimal toDecimal(String raw) {
        if (raw == null || raw.isBlank()) {
            return BigDecimal.ZERO;
        }
        try {
            return new BigDecimal(raw);
        } catch (Exception ignored) {
            return BigDecimal.ZERO;
        }
    }

    private BigDecimal toDecimal(Object value) {
        if (value == null) {
            return BigDecimal.ZERO;
        }
        if (value instanceof BigDecimal bd) {
            return bd;
        }
        if (value instanceof Number n) {
            return BigDecimal.valueOf(n.doubleValue());
        }
        return toDecimal(value.toString());
    }

    public void updateBudget(Long tenantId, Long dataSourceId, String objectId, Long budgetCents, String budgetType) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + objectId)
                .queryParam(budgetType, budgetCents.toString())
                .queryParam("access_token", token)
                .build().encode().toUri();

        webClientBuilder.build()
                .post()
                .uri(uri)
                .retrieve()
                .bodyToMono(String.class)
                .block(Duration.ofSeconds(30));
    }

    /**
     * Sets a campaign/ad set/ad status, then reads it back from Meta so the caller gets the real
     * result instead of assuming the POST took effect. Returns {status, effectiveStatus}.
     */
    public Map<String, String> updateAdStatus(Long tenantId, Long dataSourceId, String adId, String status) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);

        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + adId)
                .queryParam("status", status)
                .queryParam("access_token", token)
                .build().encode().toUri();

        String response = webClientBuilder.build()
                .post()
                .uri(uri)
                .retrieve()
                .onStatus(s -> s.is4xxClientError() || s.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi đổi trạng thái: " + body))))
                .bodyToMono(String.class)
                .block(Duration.ofSeconds(30));

        URI readBack = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + adId)
                .queryParam("fields", "status,effective_status")
                .queryParam("access_token", token)
                .build().encode().toUri();
        JsonNode current = webClientBuilder.build()
                .get()
                .uri(readBack)
                .retrieve()
                .onStatus(s -> s.is4xxClientError() || s.is5xxServerError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new RuntimeException("Meta API lỗi đọc trạng thái: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(15));
        String actualStatus = current != null ? current.path("status").asText("") : "";
        String effectiveStatus = current != null ? current.path("effective_status").asText("") : "";
        log.info("Toggle {} -> {}: meta response={}, now status={}, effective_status={}",
                adId, status, response, actualStatus, effectiveStatus);

        if (!status.equalsIgnoreCase(actualStatus)) {
            throw new IllegalStateException("Meta chưa đổi trạng thái (hiện tại: " + actualStatus
                    + ", phản hồi: " + response + ")");
        }
        return Map.of("status", actualStatus, "effectiveStatus", effectiveStatus);
    }

    /**
     * Creates a real Meta campaign. Always created PAUSED so nothing spends until a human
     * activates it in Ads Manager. dailyBudgetVnd is only set when the campaign itself owns
     * the budget (Campaign Budget Optimization) — pass null when budget lives on the ad sets.
     */
    public String createCampaign(Long tenantId, Long dataSourceId, String adAccountId,
                                  String name, String objective, Long dailyBudgetVnd, boolean adSetBudgetSharing) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        UriComponentsBuilder builder = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/campaigns")
                .queryParam("name", name)
                .queryParam("objective", objective)
                .queryParam("status", "PAUSED")
                .queryParam("special_ad_categories", "[]")
                .queryParam("access_token", token);
        if (dailyBudgetVnd != null) {
            // Campaign budget (Advantage Campaign Budget): the bid strategy lives on the campaign too.
            builder.queryParam("daily_budget", dailyBudgetVnd.toString());
            builder.queryParam("bid_strategy", "LOWEST_COST_WITHOUT_CAP");
        } else {
            // Ad-set budgets: Meta requires this flag explicitly. "true" lets ad sets borrow up to
            // 20% of each other's budget; Meta rejects it outright when the campaign owns the budget.
            builder.queryParam("is_adset_budget_sharing_enabled", String.valueOf(adSetBudgetSharing));
        }

        JsonNode response = webClientBuilder.build()
                .post().uri(builder.build().encode().toUri())
                .retrieve()
                .onStatus(status -> status.is4xxClientError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new IllegalArgumentException("Meta lỗi khi tạo chiến dịch: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        if (response == null || !response.has("id")) {
            throw new RuntimeException("Meta không trả về ID chiến dịch");
        }
        return response.get("id").asText();
    }

    /**
     * Creates a real Meta ad set (targeting + budget + Messenger destination). Always PAUSED.
     * Pass dailyBudgetVnd as null when the parent campaign owns the budget (CBO).
     */
    public String createAdSet(Long tenantId, Long dataSourceId, String adAccountId, String campaignId,
                               String name, Long dailyBudgetVnd, int ageMin, Integer ageMax,
                               String gendersOption, String pageId, String startTimeIso, boolean advantageAudience,
                               String optimizationGoal, String devicePlatformOption, List<String> customAudienceIds,
                               List<String> excludedAudienceIds,
                               DraftTargetingParser.LocationSpec locations, Map<String, Object> placementTargeting) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        Map<String, Object> targeting = new HashMap<>();
        if (placementTargeting != null) {
            targeting.putAll(placementTargeting);
        }
        targeting.put("age_min", ageMin);
        if (ageMax != null) {
            targeting.put("age_max", ageMax);
        }
        if ("Nam".equals(gendersOption)) {
            targeting.put("genders", List.of(1));
        } else if ("Nữ".equals(gendersOption)) {
            targeting.put("genders", List.of(2));
        }
        if (locations == null || locations.wholeCountry()) {
            targeting.put("geo_locations", Map.of("countries", List.of("VN")));
        } else {
            targeting.put("geo_locations", Map.of("regions", regionKeys(token, locations.includeRegions())));
        }
        if (locations != null && !locations.excludeRegions().isEmpty()) {
            targeting.put("excluded_geo_locations", Map.of("regions", regionKeys(token, locations.excludeRegions())));
        }
        if ("Di động".equals(devicePlatformOption)) {
            targeting.put("device_platforms", List.of("mobile"));
        } else if ("Máy tính".equals(devicePlatformOption)) {
            targeting.put("device_platforms", List.of("desktop"));
        }
        if (customAudienceIds != null && !customAudienceIds.isEmpty()) {
            List<Map<String, String>> audiences = new ArrayList<>();
            for (String id : customAudienceIds) {
                audiences.add(Map.of("id", id));
            }
            targeting.put("custom_audiences", audiences);
        }
        if (excludedAudienceIds != null && !excludedAudienceIds.isEmpty()) {
            List<Map<String, String>> excluded = new ArrayList<>();
            for (String id : excludedAudienceIds) {
                excluded.add(Map.of("id", id));
            }
            targeting.put("excluded_custom_audiences", excluded);
        }
        // Meta now requires this explicitly on every ad set: 1 = let Meta broaden targeting
        // beyond what's specified (Advantage Audience), 0 = use only the specified targeting.
        targeting.put("targeting_automation", Map.of("advantage_audience", advantageAudience ? 1 : 0));

        Map<String, Object> promotedObject = Map.of("page_id", pageId);

        try {
            UriComponentsBuilder builder = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/adsets")
                    .queryParam("name", name)
                    .queryParam("campaign_id", campaignId)
                    .queryParam("billing_event", "IMPRESSIONS")
                    .queryParam("optimization_goal", optimizationGoal)
                    .queryParam("destination_type", "MESSENGER")
                    .queryParam("targeting", objectMapper.writeValueAsString(targeting))
                    .queryParam("promoted_object", objectMapper.writeValueAsString(promotedObject))
                    .queryParam("status", "PAUSED")
                    .queryParam("access_token", token);
            if (dailyBudgetVnd != null) {
                builder.queryParam("daily_budget", dailyBudgetVnd.toString());
                // With a campaign budget the bid strategy is set on the campaign, not here.
                builder.queryParam("bid_strategy", "LOWEST_COST_WITHOUT_CAP");
            }
            if (startTimeIso != null && !startTimeIso.isBlank()) {
                builder.queryParam("start_time", startTimeIso);
            }

            JsonNode response = webClientBuilder.build()
                    .post().uri(builder.build().encode().toUri())
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new IllegalArgumentException("Meta lỗi khi tạo nhóm quảng cáo: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(30));

            if (response == null || !response.has("id")) {
                throw new RuntimeException("Meta không trả về ID nhóm quảng cáo");
            }
            return response.get("id").asText();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Lỗi xây dựng targeting cho nhóm quảng cáo: " + e.getMessage());
        }
    }

    /**
     * True when the campaign exists in this ad account, is not deleted/archived and has no ad sets —
     * i.e. the empty shell left by a publish whose ad sets all failed. Any lookup error means false.
     */
    public boolean isEmptyCampaign(Long tenantId, Long dataSourceId, String adAccountId, String campaignId) {
        return isReusableCampaign(tenantId, dataSourceId, adAccountId, campaignId, false);
    }

    /**
     * Whether a campaign from an earlier publish can take more ad sets: it is in this account and not deleted
     * or archived; unless {@code allowAdSets}, it must also still have none.
     */
    public boolean isReusableCampaign(Long tenantId, Long dataSourceId, String adAccountId, String campaignId,
                                      boolean allowAdSets) {
        try {
            DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
            String token = dataSourceService.decryptSecret(ds);
            URI uri = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + campaignId)
                    .queryParam("fields", "account_id,effective_status,adsets.limit(1){id}")
                    .queryParam("access_token", token)
                    .build().encode().toUri();
            JsonNode campaign = webClientBuilder.build().get().uri(uri)
                    .retrieve().bodyToMono(JsonNode.class).block(Duration.ofSeconds(30));
            if (campaign == null) return false;
            String accountId = "act_" + campaign.path("account_id").asText();
            String status = campaign.path("effective_status").asText();
            boolean hasAdSets = campaign.path("adsets").path("data").size() > 0;
            return accountId.equals(normalizeAdAccountId(adAccountId))
                    && !"DELETED".equals(status) && !"ARCHIVED".equals(status)
                    && (allowAdSets || !hasAdSets);
        } catch (Exception e) {
            log.warn("Could not check Meta campaign {} for reuse: {}", campaignId, e.getMessage());
            return false;
        }
    }

    /**
     * Resolves Vietnamese province names (any spelling: "Hà Nội", "Hanoi", "TP.HCM", "Hải Dương Province")
     * to Meta region targeting entries. Fails listing every name Meta has no region for.
     */
    private List<Map<String, String>> regionKeys(String token, List<String> names) {
        URI uri = UriComponentsBuilder
                .fromUriString(GRAPH_BASE + "/" + apiVersion + "/search")
                .queryParam("type", "adgeolocation")
                .queryParam("location_types", "[\"region\"]")
                .queryParam("country_code", "VN")
                .queryParam("q", "")
                .queryParam("limit", 200)
                .queryParam("access_token", token)
                .build().encode().toUri();
        JsonNode response = webClientBuilder.build()
                .get().uri(uri)
                .retrieve()
                .onStatus(status -> status.is4xxClientError(),
                        res -> res.bodyToMono(String.class)
                                .flatMap(body -> Mono.error(new IllegalArgumentException("Meta lỗi khi tra cứu tỉnh/thành: " + body))))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofSeconds(30));

        Map<String, String> keyByName = new HashMap<>();
        if (response != null) {
            for (JsonNode region : response.path("data")) {
                keyByName.put(DraftTargetingParser.canonicalRegion(region.path("name").asText()), region.path("key").asText());
            }
        }

        List<Map<String, String>> regions = new ArrayList<>();
        List<String> unknown = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (String name : names) {
            String key = keyByName.get(DraftTargetingParser.canonicalRegion(name));
            if (key == null) {
                unknown.add(name);
            } else if (seen.add(key)) {
                regions.add(Map.of("key", key));
            }
        }
        if (!unknown.isEmpty()) {
            throw new IllegalArgumentException("Meta không có tỉnh/thành: " + String.join(", ", unknown)
                    + " (Meta vẫn dùng 63 tỉnh cũ, VD: Hà Nội, Hải Dương, Thành phố Hồ Chí Minh)");
        }
        return regions;
    }

    /**
     * Creates an ad creative that reuses an existing Facebook Page post ("Use Existing Post" in
     * Ads Manager), instead of building new ad content. object_story_id is Meta's "{page_id}_{post_id}" format.
     */
    public String createAdCreativeFromExistingPost(Long tenantId, Long dataSourceId, String adAccountId,
                                                     String pageId, String postId, String creativeName) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);
        try {
            return postCreative(token, normalizedAccountId, pageId, postId, creativeName, true);
        } catch (IllegalArgumentException e) {
            if (e.getMessage() == null || !e.getMessage().contains("contextual_multi_ads")) throw e;
            // Meta refused the multi-advertiser opt-out; create the ad anyway and leave that to Ads Manager.
            log.warn("Meta refused contextual_multi_ads opt-out for post {}: {}", postId, e.getMessage());
            return postCreative(token, normalizedAccountId, pageId, postId, creativeName, false);
        }
    }

    private String postCreative(String token, String normalizedAccountId, String pageId, String postId,
                                String creativeName, boolean optOutMultiAdvertiser) {
        try {
            UriComponentsBuilder builder = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/adcreatives")
                    .queryParam("name", creativeName)
                    .queryParam("object_story_id", pageId + "_" + postId);
            if (optOutMultiAdvertiser) {
                // Never show this ad inside Meta's multi-advertiser units next to other brands' ads.
                builder.queryParam("contextual_multi_ads", "{\"enroll_status\":\"OPT_OUT\"}");
            }
            URI uri = builder.queryParam("access_token", token).build().encode().toUri();

            JsonNode response = webClientBuilder.build()
                    .post().uri(uri)
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new IllegalArgumentException(
                                            "Không tạo được nội dung quảng cáo từ bài viết (ID " + postId + "): " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(30));

            if (response == null || !response.has("id")) {
                throw new RuntimeException("Meta không trả về ID nội dung quảng cáo (creative)");
            }
            return response.get("id").asText();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Lỗi tạo nội dung quảng cáo từ bài viết có sẵn: " + e.getMessage());
        }
    }

    /** Creates a real Meta ad reusing an existing creative. Always PAUSED. */
    public String createAd(Long tenantId, Long dataSourceId, String adAccountId, String adSetId,
                            String name, String creativeId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        try {
            Map<String, Object> creative = Map.of("creative_id", creativeId);
            URI uri = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/ads")
                    .queryParam("name", name)
                    .queryParam("adset_id", adSetId)
                    .queryParam("creative", objectMapper.writeValueAsString(creative))
                    .queryParam("status", "PAUSED")
                    .queryParam("access_token", token)
                    .build().encode().toUri();

            JsonNode response = webClientBuilder.build()
                    .post().uri(uri)
                    .retrieve()
                    .onStatus(status -> status.is4xxClientError(),
                            res -> res.bodyToMono(String.class)
                                    .flatMap(body -> Mono.error(new IllegalArgumentException("Meta lỗi khi tạo quảng cáo: " + body))))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofSeconds(30));

            if (response == null || !response.has("id")) {
                throw new RuntimeException("Meta không trả về ID quảng cáo");
            }
            return response.get("id").asText();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Lỗi xây dựng nội dung quảng cáo: " + e.getMessage());
        }
    }

    /**
     * Debug endpoint: returns raw Meta API insights at campaign-level and ad-level
     * so the customer can verify exactly what Meta returns vs what we display.
     */
    public Map<String, Object> debugInsightsRaw(
            Long tenantId, Long dataSourceId, String adAccountId,
            LocalDate from, LocalDate to, String campaignId) {
        DataSource ds = dataSourceService.getByIdAndTenant(tenantId, dataSourceId);
        String token = dataSourceService.decryptSecret(ds);
        String normalizedAccountId = normalizeAdAccountId(adAccountId);

        String timeRange = String.format("{\"since\":\"%s\",\"until\":\"%s\"}", from, to);
        Map<String, Object> result = new HashMap<>();
        result.put("adAccountId", normalizedAccountId);
        result.put("from", from.toString());
        result.put("to", to.toString());
        result.put("campaignIdFilter", campaignId);

        // 1. Campaign-level insights (deduplicated by Meta)
        try {
            UriComponentsBuilder campaignUri = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/insights")
                    .queryParam("fields", "campaign_id,campaign_name,actions,spend,impressions,clicks,reach")
                    .queryParam("time_range", timeRange)
                    .queryParam("level", "campaign")
                    .queryParam("time_increment", "all_days")
                    .queryParam("limit", "500")
                    .queryParam("access_token", token);
            if (campaignId != null && !campaignId.isBlank()) {
                campaignUri.queryParam("filtering", "[{\"field\":\"campaign.id\",\"operator\":\"EQUAL\",\"value\":\"" + campaignId + "\"}]");
            }

            JsonNode campaignResponse = webClientBuilder.build()
                    .get().uri(campaignUri.build().encode().toUri())
                    .retrieve().bodyToMono(JsonNode.class).block(Duration.ofSeconds(60));

            List<Map<String, Object>> campaignRows = new ArrayList<>();
            long totalCampaignMsgContacts = 0;
            long totalCampaignLeads = 0;
            if (campaignResponse != null && campaignResponse.has("data")) {
                for (JsonNode row : campaignResponse.get("data")) {
                    Map<String, Object> item = new HashMap<>();
                    item.put("campaign_id", row.path("campaign_id").asText(""));
                    item.put("campaign_name", row.path("campaign_name").asText(""));
                    item.put("spend", row.path("spend").asText("0"));
                    item.put("impressions", row.path("impressions").asText("0"));
                    item.put("clicks", row.path("clicks").asText("0"));

                    // Parse all actions
                    List<Map<String, String>> actionsList = new ArrayList<>();
                    long campaignLeadMax = 0;
                    JsonNode actions = row.path("actions");
                    if (actions != null && actions.isArray()) {
                        for (JsonNode action : actions) {
                            Map<String, String> a = new HashMap<>();
                            a.put("action_type", action.path("action_type").asText(""));
                            a.put("value", action.path("value").asText("0"));
                            actionsList.add(a);

                            String type = action.path("action_type").asText("");
                            if (type.equalsIgnoreCase("onsite_conversion.messaging_first_reply")) {
                                totalCampaignMsgContacts += action.path("value").asLong(0L);
                            }
                            // Track each lead type separately, then take max to avoid double-counting
                            if (type.equalsIgnoreCase("lead") || type.equalsIgnoreCase("onsite_conversion.lead_grouped") || type.equalsIgnoreCase("leadgen_grouped")) {
                                campaignLeadMax = Math.max(campaignLeadMax, action.path("value").asLong(0L));
                            }
                        }
                    }
                    totalCampaignLeads += campaignLeadMax;
                    item.put("actions", actionsList);
                    campaignRows.add(item);
                }
            }
            result.put("campaignLevel", campaignRows);
            result.put("campaignLevel_totalMessageContacts", totalCampaignMsgContacts);
            result.put("campaignLevel_totalLeads", totalCampaignLeads);
        } catch (Exception e) {
            result.put("campaignLevel_error", e.getMessage());
        }

        // 2. Ad-level insights (NOT deduplicated — same person messaging 2 ads = counted 2x)
        try {
            String insightsField = String.format(
                "insights.time_range({'since':'%s','until':'%s'}){actions,spend,impressions,clicks}",
                from, to);

            UriComponentsBuilder adUri = UriComponentsBuilder
                    .fromUriString(GRAPH_BASE + "/" + apiVersion + "/" + normalizedAccountId + "/ads")
                    .queryParam("fields", "id,name,adset{campaign_id,campaign{name}}," + insightsField)
                    .queryParam("limit", "200")
                    .queryParam("access_token", token);

            JsonNode adResponse = webClientBuilder.build()
                    .get().uri(adUri.build().encode().toUri())
                    .retrieve().bodyToMono(JsonNode.class).block(Duration.ofSeconds(60));

            List<Map<String, Object>> adRows = new ArrayList<>();
            long totalAdMsgContacts = 0;
            long totalAdLeads = 0;
            if (adResponse != null && adResponse.has("data")) {
                for (JsonNode ad : adResponse.get("data")) {
                    String adCampaignId = ad.path("adset").path("campaign_id").asText("");
                    if (campaignId != null && !campaignId.isBlank() && !campaignId.equals(adCampaignId)) {
                        continue;
                    }

                    Map<String, Object> item = new HashMap<>();
                    item.put("ad_id", ad.path("id").asText(""));
                    item.put("ad_name", ad.path("name").asText(""));
                    item.put("campaign_id", adCampaignId);
                    item.put("campaign_name", ad.path("adset").path("campaign").path("name").asText(""));

                    JsonNode insightsRow = ad.path("insights").path("data").isArray()
                            && !ad.path("insights").path("data").isEmpty()
                            ? ad.path("insights").path("data").get(0) : null;

                    List<Map<String, String>> actionsList = new ArrayList<>();
                    long adLeadMax = 0;
                    if (insightsRow != null) {
                        item.put("spend", insightsRow.path("spend").asText("0"));
                        item.put("impressions", insightsRow.path("impressions").asText("0"));
                        JsonNode actions = insightsRow.path("actions");
                        if (actions != null && actions.isArray()) {
                            for (JsonNode action : actions) {
                                Map<String, String> a = new HashMap<>();
                                a.put("action_type", action.path("action_type").asText(""));
                                a.put("value", action.path("value").asText("0"));
                                actionsList.add(a);

                                String type = action.path("action_type").asText("");
                                if (type.equalsIgnoreCase("onsite_conversion.messaging_first_reply")) {
                                    totalAdMsgContacts += action.path("value").asLong(0L);
                                }
                                // Track each lead type separately, then take max to avoid double-counting
                                if (type.equalsIgnoreCase("lead") || type.equalsIgnoreCase("onsite_conversion.lead_grouped") || type.equalsIgnoreCase("leadgen_grouped")) {
                                    adLeadMax = Math.max(adLeadMax, action.path("value").asLong(0L));
                                }
                            }
                        }
                    }
                    totalAdLeads += adLeadMax;
                    item.put("actions", actionsList);
                    adRows.add(item);
                }
            }
            result.put("adLevel", adRows);
            result.put("adLevel_totalMessageContacts", totalAdMsgContacts);
            result.put("adLevel_totalLeads", totalAdLeads);
        } catch (Exception e) {
            result.put("adLevel_error", e.getMessage());
        }

        // 3. Explanation
        result.put("explanation", Map.of(
            "messageContacts_campaignLevel", "Số liệu từ Meta API level=campaign, action_type=onsite_conversion.messaging_first_reply. Đếm số người THỰC SỰ trả lời tin nhắn (chính xác hơn messaging_conversation_started_7d). Meta TỰ ĐỘNG deduplicate.",
            "messageContacts_adLevel", "Số liệu từ Meta API level=ad, action_type=onsite_conversion.messaging_first_reply. KHÔNG deduplicate: 1 người nhắn qua 2 ads bị đếm 2 lần.",
            "leads", "Tổng tất cả action_type chứa 'lead'. Bao gồm lead form, leadgen_grouped, v.v. KHÔNG phải số điện thoại thực.",
            "so_sanh", "Nếu campaignLevel_totalMessageContacts < adLevel_totalMessageContacts, sự chênh lệch = số người nhắn tin qua NHIỀU quảng cáo."
        ));

        return result;
    }

    private String normalizeAdAccountId(String adAccountId) {
        if (adAccountId == null || adAccountId.isBlank()) {
            throw new IllegalArgumentException("Thiếu adAccountId");
        }
        String id = adAccountId.trim();
        if (id.startsWith("act_")) {
            return id;
        }
        return "act_" + id;
    }
}
