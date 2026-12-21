package io.github.taha2samy.lkc.keycloak;

import org.keycloak.Config;
import org.keycloak.events.EventListenerProvider;
import org.keycloak.events.EventListenerProviderFactory;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

/**
 * Registers the listener under id {@code livekit-console}.
 * Enable it in Keycloak Realm Settings -> Events -> Event listeners.
 */
public class LiveKitConsoleEventListenerProviderFactory implements EventListenerProviderFactory {
  public static final String ID = "livekit-console";

  private String endpoint;
  private String secret;

  @Override
  public EventListenerProvider create(KeycloakSession session) {
    if (endpoint == null || endpoint.isBlank() || secret == null || secret.isBlank()) {
      return new LiveKitConsoleEventListenerProvider(null, null, null);
    }
    String realm = session.getContext() != null && session.getContext().getRealm() != null
        ? session.getContext().getRealm().getName()
        : null;
    return new LiveKitConsoleEventListenerProvider(endpoint, secret, realm);
  }

  @Override
  public void init(Config.Scope config) {
    this.endpoint = firstNonBlank(config.get("url"), System.getenv("LKC_EVENTS_URL"));
    this.secret = firstNonBlank(config.get("secret"), System.getenv("LKC_EVENTS_SECRET"));
  }

  @Override
  public void postInit(KeycloakSessionFactory factory) {
    // Nothing to initialize.
  }

  @Override
  public void close() {
    // Nothing to close.
  }

  @Override
  public String getId() {
    return ID;
  }

  private static String firstNonBlank(String a, String b) {
    if (a != null && !a.isBlank()) return a.trim();
    if (b != null && !b.isBlank()) return b.trim();
    return null;
  }
}
