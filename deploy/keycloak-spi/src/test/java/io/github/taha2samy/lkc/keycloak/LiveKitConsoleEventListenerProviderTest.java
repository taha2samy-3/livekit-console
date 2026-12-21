package io.github.taha2samy.lkc.keycloak;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.keycloak.events.admin.OperationType;

class LiveKitConsoleEventListenerProviderTest {
  @Test
  void classifiesDisabledAndDeletedUsers() {
    assertEquals("USER_DELETED", LiveKitConsoleEventListenerProvider.classify(OperationType.DELETE, null));
    assertEquals(
        "USER_DISABLED",
        LiveKitConsoleEventListenerProvider.classify(OperationType.UPDATE, "{\"username\":\"a\",\"enabled\": false}"));
    assertNull(
        LiveKitConsoleEventListenerProvider.classify(OperationType.UPDATE, "{\"username\":\"a\",\"enabled\":true}"));
    assertNull(LiveKitConsoleEventListenerProvider.classify(OperationType.CREATE, "{\"enabled\":false}"));
  }

  @Test
  void extractsUserIdFromResourcePath() {
    assertEquals("abc-123", LiveKitConsoleEventListenerProvider.extractUserId("users/abc-123"));
    assertNull(LiveKitConsoleEventListenerProvider.extractUserId("users/abc-123/groups/g1"));
    assertNull(LiveKitConsoleEventListenerProvider.extractUserId("groups/g1"));
  }

  @Test
  void buildsEscapedPayloadAndDeterministicSignature() {
    String body = LiveKitConsoleEventListenerProvider.buildPayload(
        "evt-1", "USER_DISABLED", "sub-1", "livekit\"dev", 1700000000000L);
    assertTrue(body.contains("\"realm\":\"livekit\\\"dev\""));
    String sig = LiveKitConsoleEventListenerProvider.sign("super-secret-key-0123456789abcdef", "1700000000", body);
    assertTrue(sig.startsWith("sha256="));
    assertEquals(7 + 64, sig.length());
    assertEquals(sig, LiveKitConsoleEventListenerProvider.sign("super-secret-key-0123456789abcdef", "1700000000", body));
  }
}
