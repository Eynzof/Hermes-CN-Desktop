import type { GatewayEvent } from "@hermes/protocol";
import type { DemoStore } from "./store";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface DemoGroupRpcContext {
  store: DemoStore;
  emit: (event: GatewayEvent) => void;
  schedule: (ms: number, fn: () => void) => void;
}

export function handleDemoGroupsRpc(
  ctx: DemoGroupRpcContext,
  method: string,
  params: Record<string, unknown>,
): { handled: true; result: unknown } | { handled: false } {
  const { store, emit, schedule } = ctx;

  if (method === "groups.capabilities") {
    return {
      handled: true,
      result: {
        protocol_version: 2,
        driver: true,
        methods: [
          "groups.list", "groups.state", "groups.log", "groups.send",
          "groups.create", "groups.rename", "groups.context", "groups.members.update",
          "groups.stop", "groups.continue", "groups.disband",
        ],
        max_log_limit: 500,
        seatable_profiles: store.profiles.map((p) => p.name),
      },
    };
  }
  if (method === "groups.list") {
    return { handled: true, result: { rooms: store.listGroupRooms(), next_offset: null } };
  }
  if (method === "groups.create") {
    const roomId = store.nextId("demo-room");
    const nowSec = Math.floor(Date.now() / 1000);
    const memberProfiles = Array.isArray(params.members) ? params.members.map(String) : ["desktop-dev", "office-ops"];
    const members = memberProfiles.map((prof, idx) => {
      const rosterRow = store.roster.find((r) => r.name === prof);
      return {
        member_id: `m-${idx + 1}`,
        profile: prof,
        handle: prof,
        display_name: rosterRow?.display_name ?? prof,
      };
    });
    const room = {
      room_id: roomId,
      name: String(params.name || "新建演示群聊"),
      members,
      authority_gateway_id: "demo-gateway-v1",
      revision: 1,
      created_at: nowSec,
      updated_at: nowSec,
      latest_seq: 0,
    };
    store.groups.set(roomId, {
      room,
      context: {
        purpose: String(params.purpose || "演示模式多智能体协作房间"),
        notes: "",
        routing: "everyone",
        lead_member_id: members[0]?.member_id ?? "",
      },
      driver_status: {
        running: true,
        working: false,
        blocked: false,
        counts: {},
        pending_actions: [],
        member_activity: [],
      },
      events: [],
    });
    emit({ type: "groups.changed", payload: { room_ids: [roomId] } });
    return { handled: true, result: { room: clone(room) } };
  }
  if (method === "groups.state") {
    const roomId = String(params.room_id ?? "");
    const state = store.groups.get(roomId);
    if (!state) throw new Error(`群聊 ${roomId} 不存在`);
    return {
      handled: true,
      result: {
        room: clone(state.room),
        driver_status: clone(state.driver_status),
        context: clone(state.context),
        change_events: true,
      },
    };
  }
  if (method === "groups.log") {
    const roomId = String(params.room_id ?? "");
    const sinceSeq = typeof params.since_seq === "number" ? params.since_seq : 0;
    const state = store.groups.get(roomId);
    if (!state) return { handled: true, result: { events: [], cursor: sinceSeq, latest_seq: 0, has_more: false } };
    const events = state.events.filter((e) => e.seq > sinceSeq);
    const latestSeq = state.room.latest_seq ?? state.events.length;
    return { handled: true, result: { events: clone(events), cursor: latestSeq, latest_seq: latestSeq, has_more: false } };
  }
  if (method === "groups.send") {
    const roomId = String(params.room_id ?? "");
    const payload = (params.payload ?? {}) as Record<string, unknown>;
    const text = String(payload.text ?? "");
    const eventId = String(params.event_id ?? store.nextId("evt"));
    const threadId = String(payload.thread_id ?? eventId);
    const userEvent = store.appendGroupEvent(roomId, {
      event_id: eventId,
      kind: "message.user",
      actor: { kind: "user", id: "demo-user", display_name: "我" },
      authority_epoch: 1,
      payload: { thread_id: threadId, text },
      created_at: Math.floor(Date.now() / 1000),
    });
    const state = store.groups.get(roomId);
    if (state && state.room.members.length > 0) {
      const responder = state.room.members[0]!;
      schedule(180, () => {
        store.appendGroupEvent(roomId, {
          event_id: store.nextId("evt-demo-reply"),
          kind: "message.member",
          actor: {
            kind: "member",
            id: responder.member_id,
            profile: responder.profile,
            display_name: responder.display_name ?? responder.handle,
          },
          authority_epoch: 1,
          payload: {
            thread_id: threadId,
            member_id: responder.member_id,
            text: `收到（演示模拟接力）：已同步记录你的问题「${text.slice(0, 40)}」。正式模式中群内成员会按 @ 路由真正并行协同处理并产出成果。`,
          },
          created_at: Math.floor(Date.now() / 1000),
        });
        emit({ type: "groups.changed", payload: { room_ids: [roomId] } });
      });
    }
    return { handled: true, result: { event: userEvent, accepted: true, driver_started: true } };
  }
  if (method === "groups.rename") {
    const roomId = String(params.room_id ?? "");
    const state = store.groups.get(roomId);
    if (state && typeof params.name === "string") {
      state.room.name = params.name;
      state.room.revision += 1;
    }
    return { handled: true, result: { room: state ? clone(state.room) : null } };
  }
  if (method === "groups.context") {
    const roomId = String(params.room_id ?? "");
    const state = store.groups.get(roomId);
    if (state) {
      if (typeof params.purpose === "string") state.context.purpose = params.purpose;
      if (typeof params.notes === "string") state.context.notes = params.notes;
      if (typeof params.routing === "string") state.context.routing = params.routing as typeof state.context.routing;
    }
    return {
      handled: true,
      result: { context: state ? clone(state.context) : { purpose: "", notes: "", routing: "everyone", lead_member_id: "" } },
    };
  }
  if (method === "groups.stop") return { handled: true, result: { cancelled: 0 } };
  if (method === "groups.continue") return { handled: true, result: { continued: true } };

  return { handled: false };
}
