import { z } from "zod";

export const AuxiliaryModelEffectiveRoute = z.object({
  provider: z.string().optional().default(""),
  model: z.string().optional().default(""),
  base_url: z.string().optional().default(""),
}).passthrough();
export type AuxiliaryModelEffectiveRoute = z.infer<typeof AuxiliaryModelEffectiveRoute>;

export const AuxiliaryModelTaskRow = z.object({
  task: z.string(),
  provider: z.string().optional().default("auto"),
  model: z.string().optional().default(""),
  base_url: z.string().optional().default(""),
  reasoning_effort: z.string().nullable().optional(),
  local_endpoint: z.boolean().optional(),
  allow_main_fallback: z.boolean().optional(),
  label: z.string().optional(),
  hint: z.string().optional(),
  plugin: z.string().optional(),
  inherit_from: z.string().nullable().optional(),
  effective: AuxiliaryModelEffectiveRoute.optional(),
}).passthrough();
export type AuxiliaryModelTaskRow = z.infer<typeof AuxiliaryModelTaskRow>;

export const AuxiliaryModelsResponse = z.object({
  tasks: z.array(AuxiliaryModelTaskRow).optional().default([]),
  main: z.object({
    provider: z.string().optional().default(""),
    model: z.string().optional().default(""),
  }).passthrough().optional(),
}).passthrough();
export type AuxiliaryModelsResponse = z.infer<typeof AuxiliaryModelsResponse>;
