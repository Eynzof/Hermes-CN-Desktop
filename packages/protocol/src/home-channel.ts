import { z } from "zod";

export const HOME_CHANNEL_CAPABILITY_KEYS = ["cron", "send_message", "notices"] as const;
export type HomeChannelCapabilityKey = (typeof HOME_CHANNEL_CAPABILITY_KEYS)[number];

export type HomeChannelSource = "auto_first_dm" | "explicit";

const NullableString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : null));

const NormalizedHomeSource = z
  .string()
  .nullable()
  .optional()
  .transform((value): HomeChannelSource => (value === "auto_first_dm" ? "auto_first_dm" : "explicit"));

export const HomeChannelReachability = z
  .object({
    cron: z.boolean(),
    send_message: z.boolean(),
    notices: z.boolean(),
  })
  .passthrough();
export type HomeChannelReachability = z.infer<typeof HomeChannelReachability>;

export const HomeChannelReasons = z.record(z.string(), z.string());
export type HomeChannelReasons = z.infer<typeof HomeChannelReasons>;

export const HomeChannelTarget = z
  .object({
    chat_id: z.string(),
    name: z.string(),
    thread_id: NullableString,
    source: NormalizedHomeSource,
  })
  .passthrough();
export type HomeChannelTarget = z.infer<typeof HomeChannelTarget>;

export const HomeChannelCandidate = z
  .object({
    chat_id: z.string(),
    thread_id: NullableString,
    name: z.string(),
    chat_type: z.string(),
    session_id: NullableString,
    reachability: HomeChannelReachability,
    reasons: HomeChannelReasons.optional().default({}),
  })
  .passthrough();
export type HomeChannelCandidate = z.infer<typeof HomeChannelCandidate>;

export const HomeChannelPlatformRow = z
  .object({
    platform: z.string(),
    name: z.string(),
    home_channel: HomeChannelTarget.nullable().optional().transform((value) => value ?? null),
    reachability: HomeChannelReachability,
    reasons: HomeChannelReasons.optional().default({}),
    candidates: z.array(HomeChannelCandidate).optional().default([]),
  })
  .passthrough();
export type HomeChannelPlatformRow = z.infer<typeof HomeChannelPlatformRow>;

export const MessagingChannelsResponse = z
  .object({
    profile: z.string(),
    platforms: z.array(HomeChannelPlatformRow),
  })
  .passthrough();
export type MessagingChannelsResponse = z.infer<typeof MessagingChannelsResponse>;

export const HomeChannelLiveStatus = z
  .object({
    applied: z.boolean(),
    state: z.string().nullable().optional(),
    detail: z.string().nullable().optional(),
  })
  .passthrough();
export type HomeChannelLiveStatus = z.infer<typeof HomeChannelLiveStatus>;

export const HomeChannelMutationResponse = z
  .object({
    ok: z.boolean(),
    profile: z.string(),
    platform: z.string(),
    home_channel: HomeChannelTarget.nullable().optional().transform((value) => value ?? null),
    reachability: HomeChannelReachability,
    reasons: HomeChannelReasons.optional().default({}),
    hot_served: z.boolean(),
    live: HomeChannelLiveStatus,
  })
  .passthrough();
export type HomeChannelMutationResponse = z.infer<typeof HomeChannelMutationResponse>;

export const HomeChannelErrorDetail = z
  .object({
    code: z.string().optional(),
    reachability: HomeChannelReachability.optional(),
    reasons: HomeChannelReasons.optional(),
  })
  .passthrough();
export type HomeChannelErrorDetail = z.infer<typeof HomeChannelErrorDetail>;

export const MessagingPlatformUpdateResponse = z
  .object({
    ok: z.boolean(),
    platform: z.string().optional(),
    hot_served: z.boolean().optional(),
    live: HomeChannelLiveStatus.optional(),
  })
  .passthrough();
export type MessagingPlatformUpdateResponse = z.infer<typeof MessagingPlatformUpdateResponse>;

/**
 * Request body for `PUT /api/messaging/home-channel?profile=<profile>`.
 * Core enforces `extra="forbid"`: never include `profile` or extra fields in the body.
 */
export interface SetHomeChannelInput {
  platform: string;
  chat_id: string;
  thread_id?: string | null;
  name?: string | null;
}

export interface SetHomeChannelPayload {
  platform: string;
  chat_id: string;
  thread_id: string | null;
  name?: string;
}

export interface MessagingPlatformUpdateBody {
  enabled?: boolean;
  env?: Record<string, string>;
  clear_env?: string[];
}
