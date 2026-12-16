import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Habitica, HabiticaError } from "./habitica.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }],
});

const fail = (e: unknown): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
});

const TYPE_TO_QUERY = {
  habit: "habits",
  daily: "dailys",
  todo: "todos",
  completed_todo: "completedTodos",
} as const;

// Keep tool output small: only the fields useful for tracking and analysis.
function slimTask(t: any) {
  const base: Record<string, unknown> = {
    id: t.id ?? t._id,
    alias: t.alias,
    type: t.type,
    text: t.text,
    notes: t.notes || undefined,
    priority: t.priority,
    tags: t.tags?.length ? t.tags : undefined,
  };
  if (t.type === "habit") {
    Object.assign(base, { up: t.up, down: t.down, counterUp: t.counterUp, counterDown: t.counterDown, frequency: t.frequency });
  }
  if (t.type === "daily") {
    Object.assign(base, {
      completed: t.completed,
      isDue: t.isDue,
      streak: t.streak,
      frequency: t.frequency,
      everyX: t.everyX,
      repeat: t.frequency === "weekly" ? t.repeat : undefined,
    });
  }
  if (t.type === "todo") {
    Object.assign(base, { completed: t.completed, date: t.date || undefined, dateCompleted: t.dateCompleted });
  }
  if (t.checklist?.length) {
    base.checklist = t.checklist.map((c: any) => ({ id: c.id, text: c.text, completed: c.completed }));
  }
  return base;
}

// Habitica stores timezoneOffset like JS getTimezoneOffset(): Dubai (UTC+4) = -240.
function localDate(ms: number, tzOffsetMin: number): string {
  return new Date(ms - tzOffsetMin * 60_000).toISOString().slice(0, 10);
}

const priorityMap = { trivial: 0.1, easy: 1, medium: 1.5, hard: 2 } as const;
const weekdays = z
  .object({
    m: z.boolean(), t: z.boolean(), w: z.boolean(), th: z.boolean(),
    f: z.boolean(), s: z.boolean(), su: z.boolean(),
  })
  .partial();

export function buildServer(getClient: () => Habitica = () => Habitica.fromEnv()): McpServer {
  const server = new McpServer({ name: "habitica", version: "1.0.0" });

  const run = (fn: (h: Habitica) => Promise<unknown>) => async (): Promise<ToolResult> => {
    try {
      return ok(await fn(getClient()));
    } catch (e) {
      return fail(e instanceof HabiticaError ? e : new Error(`Unexpected error: ${(e as Error).message}`));
    }
  };

  server.registerTool(
    "list_tasks",
    {
      title: "List Habitica tasks",
      description:
        "List the user's Habitica habits, dailies and/or to-dos with current status (daily completed/isDue/streak, habit counters). Omit type to get habits, dailies and to-dos together.",
      inputSchema: {
        type: z.enum(["habit", "daily", "todo", "completed_todo"]).optional()
          .describe("Filter by task type. completed_todo returns recently completed to-dos."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ type }) =>
      run(async (h) => {
        if (type) {
          const tasks = await h.request<any[]>("GET", `/tasks/user?type=${TYPE_TO_QUERY[type]}`);
          return tasks.map(slimTask);
        }
        const tasks = await h.request<any[]>("GET", "/tasks/user");
        const slim = tasks.filter((t) => t.type !== "reward").map(slimTask);
        return {
          habits: slim.filter((t) => t.type === "habit"),
          dailies: slim.filter((t) => t.type === "daily"),
          todos: slim.filter((t) => t.type === "todo"),
        };
      })(),
  );

  server.registerTool(
    "score_task",
    {
      title: "Score a task (mark done / missed)",
      description:
        "Score a Habitica task. 'up' = done / positive habit; 'down' = negative habit, or un-check a daily/to-do. Affects avatar XP, gold and HP. Returns updated stats.",
      inputSchema: {
        task_id: z.string().describe("Task id or alias (from list_tasks)."),
        direction: z.enum(["up", "down"]),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ task_id, direction }) =>
      run(async (h) => {
        const r = await h.request<any>("POST", `/tasks/${encodeURIComponent(task_id)}/score/${direction}`);
        return {
          scored: direction,
          task_id,
          delta: r.delta,
          stats: { hp: r.hp, mp: r.mp, exp: r.exp, gp: r.gp, lvl: r.lvl },
          drop: r._tmp?.drop?.dialog,
        };
      })(),
  );

  server.registerTool(
    "score_checklist_item",
    {
      title: "Toggle a checklist item",
      description: "Toggle a checklist item on a daily or to-do (done <-> not done).",
      inputSchema: {
        task_id: z.string(),
        item_id: z.string().describe("Checklist item id (from list_tasks)."),
      },
    },
    async ({ task_id, item_id }) =>
      run(async (h) =>
        slimTask(
          await h.request("POST", `/tasks/${encodeURIComponent(task_id)}/checklist/${encodeURIComponent(item_id)}/score`),
        ),
      )(),
  );

  const taskFields = {
    text: z.string().describe("Task title."),
    notes: z.string().optional(),
    difficulty: z.enum(["trivial", "easy", "medium", "hard"]).optional(),
    up: z.boolean().optional().describe("Habits only: show + button."),
    down: z.boolean().optional().describe("Habits only: show - button."),
    frequency: z.enum(["daily", "weekly", "monthly", "yearly"]).optional()
      .describe("Dailies: repeat schedule. Habits: counter reset period (daily/weekly/monthly)."),
    every_x: z.number().int().min(0).optional().describe("Dailies: repeat every X days/weeks/etc."),
    repeat: weekdays.optional().describe("Dailies with weekly frequency: which weekdays it is due."),
    start_date: z.string().optional().describe("Dailies: start date, YYYY-MM-DD."),
    due_date: z.string().optional().describe("To-dos: due date, YYYY-MM-DD."),
    checklist: z.array(z.string()).optional().describe("Dailies/to-dos: checklist item texts (create only)."),
  };

  const toBody = (a: any) => {
    const body: Record<string, unknown> = {};
    if (a.text !== undefined) body.text = a.text;
    if (a.notes !== undefined) body.notes = a.notes;
    if (a.difficulty) body.priority = priorityMap[a.difficulty as keyof typeof priorityMap];
    if (a.up !== undefined) body.up = a.up;
    if (a.down !== undefined) body.down = a.down;
    if (a.frequency) body.frequency = a.frequency;
    if (a.every_x !== undefined) body.everyX = a.every_x;
    if (a.repeat) body.repeat = a.repeat;
    if (a.start_date) body.startDate = a.start_date;
    if (a.due_date) body.date = a.due_date;
    if (a.checklist) body.checklist = a.checklist.map((text: string) => ({ text, completed: false }));
    return body;
  };

  server.registerTool(
    "create_task",
    {
      title: "Create a task",
      description: "Create a Habitica habit, daily or to-do.",
      inputSchema: { type: z.enum(["habit", "daily", "todo"]), ...taskFields },
    },
    async (args) => run(async (h) => slimTask(await h.request("POST", "/tasks/user", { type: args.type, ...toBody(args) })))(),
  );

  const { checklist: _omit, ...updateFields } = taskFields;
  server.registerTool(
    "update_task",
    {
      title: "Edit a task",
      description: "Edit an existing task's title, notes, difficulty or schedule. Only the fields given are changed.",
      inputSchema: { task_id: z.string(), ...updateFields, text: z.string().optional() },
    },
    async ({ task_id, ...rest }) =>
      run(async (h) => slimTask(await h.request("PUT", `/tasks/${encodeURIComponent(task_id)}`, toBody(rest))))(),
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete a task",
      description: "Permanently delete a Habitica task and its history. Confirm with the user before calling.",
      inputSchema: { task_id: z.string() },
      annotations: { destructiveHint: true },
    },
    async ({ task_id }) =>
      run(async (h) => {
        await h.request("DELETE", `/tasks/${encodeURIComponent(task_id)}`);
        return { deleted: task_id };
      })(),
  );

  server.registerTool(
    "get_history",
    {
      title: "Habit and daily history",
      description:
        "Per-day history for habits and dailies over the last N days, for habit analysis. Dailies: completed and isDue per day. Habits: up/down clicks per day. Dates are in the user's Habitica timezone.",
      inputSchema: {
        days: z.number().int().min(1).max(365).default(14),
        task_id: z.string().optional().describe("Limit to one task (id or alias)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ days, task_id }) =>
      run(async (h) => {
        const [user, tasks] = await Promise.all([
          h.request<any>("GET", "/user?userFields=preferences.timezoneOffset,preferences.dayStart"),
          task_id
            ? h.request<any>("GET", `/tasks/${encodeURIComponent(task_id)}`).then((t) => [t])
            : h.request<any[]>("GET", "/tasks/user"),
        ]);
        const tz = user?.preferences?.timezoneOffset ?? 0;
        const since = Date.now() - days * 86_400_000;
        return {
          days,
          timezoneOffsetMinutes: tz,
          tasks: (tasks as any[])
            .filter((t) => t.type === "habit" || t.type === "daily")
            .map((t) => {
              const entries = (t.history ?? []).filter((e: any) => new Date(e.date).getTime() >= since);
              if (t.type === "daily") {
                return {
                  id: t.id ?? t._id, text: t.text, type: "daily", streak: t.streak,
                  history: entries.map((e: any) => ({
                    date: localDate(new Date(e.date).getTime(), tz),
                    completed: e.completed, isDue: e.isDue,
                  })),
                };
              }
              // Habits: aggregate per local day
              const byDay: Record<string, { up: number; down: number }> = {};
              for (const e of entries) {
                const d = localDate(new Date(e.date).getTime(), tz);
                byDay[d] ??= { up: 0, down: 0 };
                byDay[d].up += e.scoredUp ?? 0;
                byDay[d].down += e.scoredDown ?? 0;
              }
              return {
                id: t.id ?? t._id, text: t.text, type: "habit",
                history: Object.entries(byDay).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
              };
            }),
        };
      })(),
  );

  server.registerTool(
    "get_user_stats",
    {
      title: "Avatar stats",
      description: "Current Habitica avatar stats: level, HP, XP, mana, gold, class, and whether the user is resting in the inn.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      run(async (h) => {
        const u = await h.request<any>("GET", "/user?userFields=stats,profile.name,preferences.sleep,lastCron");
        const s = u.stats ?? {};
        return {
          name: u.profile?.name,
          level: s.lvl, class: s.class,
          hp: s.hp, maxHp: s.maxHealth ?? 50,
          exp: s.exp, toNextLevel: s.toNextLevel,
          mp: s.mp, maxMp: s.maxMP ?? undefined,
          gold: s.gp,
          restingInInn: u.preferences?.sleep,
          lastCron: u.lastCron,
        };
      })(),
  );

  return server;
}
