package io.github.taha2samy.lkc.keycloak;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.keycloak.events.Event;
import org.keycloak.events.EventListenerProvider;
import org.keycloak.events.admin.AdminEvent;
import org.keycloak.events.admin.OperationType;
import org.keycloak.events.admin.ResourceType;

/**
 * Forwards USER_DISABLED and USER_DELETED admin events to the LiveKit Console receiver
 * ({@code POST /internal/keycloak-events}) signed with HMAC-SHA256.
 * Zero third-party runtime deps so a single JAR drops cleanly into {@code /opt/keycloak/providers}.
 */
public class LiveKitConsoleEventListenerProvider implements EventListenerProvider {
  private static final Logger LOG = Logger.getLogger(LiveKitConsoleEventListenerProvider.class.getName());
  private static final Pattern USER_PATH = Pattern.compile("^users/([^/]+)$");
  private static final Pattern ENABLED_FALSE = Pattern.compile("\"enabled\"\\s*:\\s*false\\b");
  private static final HttpClient HTTP = HttpClient.newBuilder()
      .connectTimeout(Duration.ofSeconds(3))
      .build();

  private final String endpoint;
  private final String secret;
  private final String realm;

  public LiveKitConsoleEventListenerProvider(String endpoint, String secret, String realm) {
    this.endpoint = endpoint;
    this.secret = secret;
    this.realm = realm;
  }

  @Override
  public void onEvent(Event event) {
    // Only admin events can disable or delete a user.
  }

  @Override
  public void onEvent(AdminEvent event, boolean includeRepresentation) {
    if (endpoint == null || secret == null || event == null) return;
    if (event.getResourceType() != ResourceType.USER) return;

    String type = classify(event.getOperationType(), event.getRepresentation());
    if (type == null) return;

    String userId = extractUserId(event.getResourcePath());
    if (userId == null) return;

    String id = event.getId() != null && !event.getId().isBlank()
        ? event.getId()
        : UUID.randomUUID().toString();
    long tsSeconds = Instant.now().getEpochSecond();
    long eventTime = event.getTime() > 0 ? event.getTime() : tsSeconds * 1000L;
    String body = buildPayload(id, type, userId, realm, eventTime);
    String ts = Long.toString(tsSeconds);
    String sig = sign(secret, ts, body);

    HttpRequest req = HttpRequest.newBuilder()
        .uri(URI.create(endpoint))
        .timeout(Duration.ofSeconds(5))
        .header("Content-Type", "application/json")
        .header("X-LKC-Timestamp", ts)
        .header("X-LKC-Signature", sig)
        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
        .build();

    HTTP.sendAsync(req, HttpResponse.BodyHandlers.discarding())
        .thenAccept(res -> {
          if (res.statusCode() >= 400) {
            LOG.log(Level.WARNING, "LiveKit Console rejected Keycloak event {0}: HTTP {1}",
                new Object[] { id, res.statusCode() });
          }
        })
        .exceptionally(err -> {
          LOG.log(Level.WARNING, "Failed to send Keycloak event " + id + " to LiveKit Console", err);
          return null;
        });
  }

  @Override
  public void close() {
    // Nothing to close.
  }

  static String classify(OperationType op, String representation) {
    if (op == OperationType.DELETE) return "USER_DELETED";
    if (op == OperationType.UPDATE && representation != null && ENABLED_FALSE.matcher(representation).find()) {
      return "USER_DISABLED";
    }
    return null;
  }

  static String extractUserId(String resourcePath) {
    if (resourcePath == null) return null;
    Matcher m = USER_PATH.matcher(resourcePath);
    return m.matches() ? m.group(1) : null;
  }

  static String buildPayload(String id, String type, String userId, String realm, long time) {
    StringBuilder sb = new StringBuilder();
    sb.append('{');
    sb.append("\"id\":\"").append(esc(id)).append("\",");
    sb.append("\"type\":\"").append(esc(type)).append("\",");
    sb.append("\"userId\":\"").append(esc(userId)).append("\",");
    if (realm != null && !realm.isBlank()) {
      sb.append("\"realm\":\"").append(esc(realm)).append("\",");
    }
    sb.append("\"time\":").append(time);
    sb.append('}');
    return sb.toString();
  }

  static String sign(String secret, String timestamp, String body) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      byte[] digest = mac.doFinal((timestamp + "." + body).getBytes(StandardCharsets.UTF_8));
      return "sha256=" + HexFormat.of().formatHex(digest);
    } catch (Exception e) {
      throw new IllegalStateException("HMAC-SHA256 unavailable", e);
    }
  }

  private static String esc(String s) {
    StringBuilder out = new StringBuilder(s.length());
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '\\' -> out.append("\\\\");
        case '"' -> out.append("\\\"");
        case '\n' -> out.append("\\n");
        case '\r' -> out.append("\\r");
        case '\t' -> out.append("\\t");
        default -> {
          if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
          else out.append(c);
        }
      }
    }
    return out.toString();
  }
}
