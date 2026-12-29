import type { KanbanEventsQuery } from "@/lib/kanban/socket";

interface DemoKanbanSubscriber {
  query: () => KanbanEventsQuery;
  onMessage: (data: unknown) => void;
}

export class DemoKanbanEventBus {
  private readonly subscribers = new Set<DemoKanbanSubscriber>();

  open = (query: () => KanbanEventsQuery, onMessage: (data: unknown) => void): (() => void) => {
    const sub: DemoKanbanSubscriber = { query, onMessage };
    this.subscribers.add(sub);
    return () => {
      this.subscribers.delete(sub);
    };
  };

  emit(boardSlug: string, cursor: number, events: Array<{ id: number; kind: string; task_id?: string }>): void {
    const frame = { cursor, events };
    for (const sub of Array.from(this.subscribers)) {
      try {
        const q = sub.query();
        if (!q.board || q.board === boardSlug) {
          sub.onMessage(frame);
        }
      } catch {
        // Isolate failing subscriber.
      }
    }
  }

  clear(): void {
    this.subscribers.clear();
  }
}
