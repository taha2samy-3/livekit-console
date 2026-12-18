/**
 * Typed view of the schema for Drizzle queries. The source of truth is drizzle/*.sql
 * (partitions, RLS and grants are hand-written there). Keep the two in step.
 */
import {
  boolean,
  customType,
  inet,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const connections = pgTable('connections', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  apiKey: text('api_key').notNull(),
  apiSecretRef: text('api_secret_ref').notNull(),
  mode: text('mode', { enum: ['shared', 'dedicated'] }).notNull(),
  prometheusUrl: text('prometheus_url'),
  status: text('status').notNull(),
  lastWebhookAt: ts('last_webhook_at'),
  createdAt: ts('created_at').notNull(),
});

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  connectionId: uuid('connection_id').notNull(),
  roomPrefix: text('room_prefix').notNull(),
  keycloakGroup: text('keycloak_group').notNull(),
  archivedAt: ts('archived_at'),
  createdAt: ts('created_at').notNull(),
});

export const projectSettings = pgTable('project_settings', {
  projectId: uuid('project_id').primaryKey(),
  settings: jsonb('settings').notNull(),
});

export const systemState = pgTable('system_state', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

export const usersSeen = pgTable('users_seen', {
  sub: text('sub').primaryKey(),
  displayName: text('display_name'),
  email: text('email'),
  lastSeenAt: ts('last_seen_at').notNull(),
  disabledAt: ts('disabled_at'),
});

export const authSessions = pgTable('auth_sessions', {
  id: text('id').primaryKey(),
  sub: text('sub').notNull(),
  kcSid: text('kc_sid'),
  tokensEnc: bytea('tokens_enc').notNull(),
  csrfToken: text('csrf_token').notNull(),
  createdAt: ts('created_at').notNull(),
  lastUsedAt: ts('last_used_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  ip: inet('ip'),
  userAgent: text('user_agent'),
});

export const webhookEvents = pgTable('webhook_events', {
  id: uuid('id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  eventId: text('event_id').notNull(),
  event: text('event').notNull(),
  roomName: text('room_name'),
  projectId: uuid('project_id'),
  payload: jsonb('payload').notNull(),
  receivedAt: ts('received_at').notNull(),
  processedAt: ts('processed_at'),
  error: text('error'),
});

export const roomSessions = pgTable('room_sessions', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  roomSid: text('room_sid').notNull(),
  roomName: text('room_name').notNull(),
  startedAt: ts('started_at').notNull(),
  endedAt: ts('ended_at'),
  endedReason: text('ended_reason'),
  peakParticipants: integer('peak_participants').notNull(),
  hasRecording: boolean('has_recording').notNull(),
  hasSip: boolean('has_sip').notNull(),
  hasAgent: boolean('has_agent').notNull(),
  metadata: jsonb('metadata'),
});

export const participantSessions = pgTable('participant_sessions', {
  id: uuid('id').notNull(),
  projectId: uuid('project_id').notNull(),
  roomSessionId: uuid('room_session_id').notNull(),
  participantSid: text('participant_sid').notNull(),
  identity: text('identity').notNull(),
  name: text('name'),
  kind: text('kind').notNull(),
  kcSub: text('kc_sub'),
  joinedAt: ts('joined_at').notNull(),
  leftAt: ts('left_at'),
  leftReason: text('left_reason'),
  attributes: jsonb('attributes'),
  sipFrom: text('sip_from'),
  sipTo: text('sip_to'),
});

export const trackEvents = pgTable('track_events', {
  id: uuid('id').notNull(),
  projectId: uuid('project_id').notNull(),
  participantSessionId: uuid('participant_session_id'),
  roomSessionId: uuid('room_session_id'),
  trackSid: text('track_sid').notNull(),
  kind: text('kind'),
  source: text('source'),
  event: text('event').notNull(),
  at: ts('at').notNull(),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').notNull(),
  at: ts('at').notNull(),
  projectId: uuid('project_id'),
  actorSub: text('actor_sub').notNull(),
  actorName: text('actor_name'),
  via: text('via', { enum: ['web', 'mcp', 'service', 'system'] }).notNull(),
  clientId: text('client_id'),
  ip: inet('ip'),
  requestId: text('request_id'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  result: text('result', { enum: ['success', 'denied', 'error'] }).notNull(),
  details: jsonb('details'),
});
