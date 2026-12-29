import { useMemo, useState } from "react";
import { Input, SegmentedControl, Select } from "@hermes/shared-ui";
import { SCHEDULE_PRESETS } from "./cron-display";
import {
  COMMON_TIMEZONES,
  INTERVAL_QUICK_OPTIONS,
  WEEKDAY_OPTIONS,
  buildDailyExpr,
  buildIntervalExpr,
  buildOnceExpr,
  buildWeeklyExpr,
  computeNextRuns,
  defaultOnceDateTime,
  formatCountdown,
  formatPreviewRunTime,
  formatTimezoneLabel,
  parseScheduleForBuilder,
  resolveActiveTimezone,
  type IntervalUnit,
  type ScheduleBuilderMode,
} from "./cron-schedule-preview";
import b from "./cron-schedule-builder.module.css";

interface CronScheduleBuilderProps {
  schedule: string;
  timezone: string;
  onScheduleChange: (schedule: string) => void;
  onTimezoneChange: (timezone: string) => void;
  now?: Date;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ScheduleBuilderMode; label: string }> = [
  { value: "interval", label: "间隔重复" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "once", label: "单次执行" },
  { value: "custom", label: "自定义 Cron" },
];

export function CronScheduleBuilder({
  schedule,
  timezone,
  onScheduleChange,
  onTimezoneChange,
  now,
}: CronScheduleBuilderProps) {
  const activeTimezone = resolveActiveTimezone(timezone);
  const localTimezone = resolveActiveTimezone(null);
  const timezoneLabel = formatTimezoneLabel(activeTimezone, now);

  const initialParsed = useMemo(
    () => parseScheduleForBuilder(schedule, timezone),
    // Initialize mode and visual control values once per opened job (caller keys by job id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [mode, setMode] = useState<ScheduleBuilderMode>(initialParsed.mode);
  const [intervalValue, setIntervalValue] = useState<number>(
    initialParsed.mode === "interval" ? initialParsed.value : 1,
  );
  const [intervalDraft, setIntervalDraft] = useState<string>(
    String(initialParsed.mode === "interval" ? initialParsed.value : 1),
  );
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>(
    initialParsed.mode === "interval" ? initialParsed.unit : "h",
  );
  const [timeOfDay, setTimeOfDay] = useState<string>(
    initialParsed.mode === "daily" || initialParsed.mode === "weekly" ? initialParsed.time : "09:00",
  );
  const [weekdays, setWeekdays] = useState<number[]>(
    initialParsed.mode === "weekly" ? initialParsed.weekdays : [1, 2, 3, 4, 5],
  );
  const defaultOnce = useMemo(() => defaultOnceDateTime(activeTimezone, now), [activeTimezone, now]);
  const [onceDate, setOnceDate] = useState<string>(
    initialParsed.mode === "once" ? initialParsed.date : defaultOnce.date,
  );
  const [onceTime, setOnceTime] = useState<string>(
    initialParsed.mode === "once" ? initialParsed.time : defaultOnce.time,
  );

  const timezoneOptions = useMemo(() => {
    const unique = new Set<string>(COMMON_TIMEZONES);
    if (localTimezone) unique.add(localTimezone);
    if (timezone.trim()) unique.add(timezone.trim());
    return [...unique];
  }, [localTimezone, timezone]);

  const preview = useMemo(
    () => computeNextRuns(schedule, { now, timeZone: timezone, count: 3 }),
    [now, schedule, timezone],
  );

  const handleModeChange = (nextMode: ScheduleBuilderMode) => {
    setMode(nextMode);
    const reparsed = mode === "custom" ? parseScheduleForBuilder(schedule, activeTimezone) : null;
    if (nextMode === "interval") {
      if (reparsed?.mode === "interval") {
        setIntervalValue(reparsed.value);
        setIntervalDraft(String(reparsed.value));
        setIntervalUnit(reparsed.unit);
        onScheduleChange(buildIntervalExpr(reparsed.value, reparsed.unit));
      } else {
        setIntervalDraft(String(intervalValue));
        onScheduleChange(buildIntervalExpr(intervalValue, intervalUnit));
      }
    } else if (nextMode === "daily") {
      if (reparsed?.mode === "daily") {
        setTimeOfDay(reparsed.time);
        onScheduleChange(buildDailyExpr(reparsed.time));
      } else {
        onScheduleChange(buildDailyExpr(timeOfDay));
      }
    } else if (nextMode === "weekly") {
      if (reparsed?.mode === "weekly") {
        setWeekdays(reparsed.weekdays);
        setTimeOfDay(reparsed.time);
        onScheduleChange(buildWeeklyExpr(reparsed.weekdays, reparsed.time));
      } else {
        onScheduleChange(buildWeeklyExpr(weekdays, timeOfDay));
      }
    } else if (nextMode === "once") {
      if (reparsed?.mode === "once") {
        setOnceDate(reparsed.date);
        setOnceTime(reparsed.time);
        onScheduleChange(buildOnceExpr(reparsed.date, reparsed.time, activeTimezone));
      } else {
        onScheduleChange(buildOnceExpr(onceDate, onceTime, activeTimezone));
      }
    }
  };

  const handleIntervalChange = (nextVal: number, nextUnit: IntervalUnit) => {
    const safeVal = Number.isFinite(nextVal) && nextVal >= 1 ? Math.floor(nextVal) : 1;
    setIntervalValue(safeVal);
    setIntervalDraft(String(safeVal));
    setIntervalUnit(nextUnit);
    onScheduleChange(buildIntervalExpr(safeVal, nextUnit));
  };

  const handleIntervalDraftChange = (raw: string) => {
    setIntervalDraft(raw);
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isInteger(parsed) && parsed >= 1) {
        setIntervalValue(parsed);
        onScheduleChange(buildIntervalExpr(parsed, intervalUnit));
      }
    }
  };

  const handleIntervalDraftBlur = () => {
    const trimmed = intervalDraft.trim();
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
    setIntervalDraft(Number.isInteger(parsed) && parsed >= 1 ? String(parsed) : String(intervalValue));
  };

  const handleDailyTimeChange = (nextTime: string) => {
    setTimeOfDay(nextTime);
    onScheduleChange(buildDailyExpr(nextTime));
  };

  const handleToggleWeekday = (day: number) => {
    const exists = weekdays.includes(day);
    if (exists && weekdays.length === 1) return;
    const nextDays = exists ? weekdays.filter((d) => d !== day) : [...weekdays, day];
    setWeekdays(nextDays);
    onScheduleChange(buildWeeklyExpr(nextDays, timeOfDay));
  };

  const handleWeeklyTimeChange = (nextTime: string) => {
    setTimeOfDay(nextTime);
    onScheduleChange(buildWeeklyExpr(weekdays, nextTime));
  };

  const handleOnceChange = (nextDate: string, nextTime: string) => {
    setOnceDate(nextDate);
    setOnceTime(nextTime);
    onScheduleChange(buildOnceExpr(nextDate, nextTime, activeTimezone));
  };

  const handleTimezoneSelect = (nextTz: string) => {
    onTimezoneChange(nextTz);
    if (mode === "once" && onceDate && onceTime) {
      const targetZone = resolveActiveTimezone(nextTz);
      const rebuilt = buildOnceExpr(onceDate, onceTime, targetZone);
      if (rebuilt) onScheduleChange(rebuilt);
    }
  };

  return (
    <div className={b.builder}>
      <div className={b.headerRow}>
        <label htmlFor={mode === "custom" ? "cron-schedule-input" : undefined} className={b.sectionLabel}>
          运行计划
        </label>
        <span className={b.tzBadge} data-testid="cron-active-timezone">
          {timezoneLabel}
        </span>
      </div>

      <SegmentedControl
        ariaLabel="运行频率"
        size="sm"
        fullWidth
        value={mode}
        options={MODE_OPTIONS}
        onValueChange={handleModeChange}
        className={b.modeTabs}
      />

      <div className={b.controlsPanel}>
        {mode === "interval" ? (
          <>
            <div className={b.chipRow}>
              {INTERVAL_QUICK_OPTIONS.map((opt) => (
                <button
                  key={opt.expr}
                  type="button"
                  className={b.chip}
                  data-active={schedule.trim() === opt.expr ? "true" : undefined}
                  onClick={() => handleIntervalChange(opt.value, opt.unit)}
                >
                  每 {opt.label}
                </button>
              ))}
            </div>
            <div className={b.inlineRow}>
              <span className={b.previewMuted}>每</span>
              <Input
                type="number"
                min={1}
                step={1}
                aria-label="间隔数值"
                className={b.numberInput}
                value={intervalDraft}
                onChange={(event) => handleIntervalDraftChange(event.target.value)}
                onBlur={handleIntervalDraftBlur}
              />
              <Select
                aria-label="间隔单位"
                fullWidth={false}
                className={b.unitSelect}
                value={intervalUnit}
                onChange={(event) => handleIntervalChange(intervalValue, event.target.value as IntervalUnit)}
              >
                <option value="m">分钟</option>
                <option value="h">小时</option>
                <option value="d">天</option>
              </Select>
              <span className={b.previewMeta}>{schedule}</span>
            </div>
          </>
        ) : null}

        {mode === "daily" ? (
          <div className={b.inlineRow}>
            <span className={b.previewMuted}>每天执行时间</span>
            <input
              type="time"
              aria-label="执行时间"
              className={b.nativeInput}
              value={timeOfDay}
              onChange={(event) => handleDailyTimeChange(event.target.value)}
            />
            <span className={b.previewMeta}>{schedule}</span>
          </div>
        ) : null}

        {mode === "weekly" ? (
          <>
            <div className={b.weekdayRow} role="group" aria-label="执行星期">
              {WEEKDAY_OPTIONS.map((item) => {
                const pressed = weekdays.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-label={item.label}
                    aria-pressed={pressed}
                    className={b.weekdayChip}
                    onClick={() => handleToggleWeekday(item.value)}
                  >
                    {item.short}
                  </button>
                );
              })}
            </div>
            <div className={b.inlineRow}>
              <span className={b.previewMuted}>执行时间</span>
              <input
                type="time"
                aria-label="执行时间"
                className={b.nativeInput}
                value={timeOfDay}
                onChange={(event) => handleWeeklyTimeChange(event.target.value)}
              />
              <span className={b.previewMeta}>{schedule}</span>
            </div>
          </>
        ) : null}

        {mode === "once" ? (
          <div className={b.inlineRow}>
            <input
              type="date"
              aria-label="执行日期"
              className={b.nativeInput}
              value={onceDate}
              onChange={(event) => handleOnceChange(event.target.value, onceTime)}
            />
            <input
              type="time"
              aria-label="执行时间"
              className={b.nativeInput}
              value={onceTime}
              onChange={(event) => handleOnceChange(onceDate, event.target.value)}
            />
            <span className={b.previewMeta}>{schedule || "请选择日期与时间"}</span>
          </div>
        ) : null}

        {mode === "custom" ? (
          <>
            <Input
              id="cron-schedule-input"
              aria-label="运行计划"
              value={schedule}
              onChange={(event) => onScheduleChange(event.target.value)}
              placeholder="0 9 * * *"
            />
            <div className={b.chipRow}>
              {SCHEDULE_PRESETS.map((preset) => (
                <button
                  key={preset.expr}
                  type="button"
                  className={b.chip}
                  data-active={schedule.trim() === preset.expr ? "true" : undefined}
                  onClick={() => onScheduleChange(preset.expr)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>

      {schedule.trim() ? (
        preview.valid ? (
          <div className={b.previewCard} aria-label="计划预览">
            <div className={b.previewHeader}>
              <span className={b.previewSummary}>解析预览：{preview.summary}</span>
              <span className={b.previewMeta}>时区：{preview.timezoneLabel}</span>
            </div>
            {preview.nextRuns.length > 0 ? (
              <ol className={b.previewRuns} aria-label={`未来 ${preview.nextRuns.length} 次预计执行时间`}>
                {preview.nextRuns.map((runDate, index) => (
                  <li key={`${runDate.getTime()}:${index}`} className={b.previewRunItem}>
                    <span>
                      {index + 1}. {formatPreviewRunTime(runDate, preview.timezone)}
                    </span>
                    {index === 0 ? (
                      <span className={b.previewCountdown}>{preview.nextRunCountdown}</span>
                    ) : (
                      <span className={b.previewCountdown}>{formatCountdown(runDate, now)}</span>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <span className={b.previewMuted}>该单次时间已过，不会再自动执行。</span>
            )}
          </div>
        ) : (
          <div className={b.previewError} role="alert">
            {preview.error}
          </div>
        )
      ) : null}

      <div className={b.tzRow}>
        <label htmlFor="cron-timezone-select" className={b.tzLabel}>
          任务时区（默认跟随档案）
        </label>
        <Select
          id="cron-timezone-select"
          aria-label="任务时区"
          fullWidth={false}
          className={b.tzSelect}
          value={timezone}
          onChange={(event) => handleTimezoneSelect(event.target.value)}
        >
          <option value="">跟随档案默认（{formatTimezoneLabel(localTimezone, now)}）</option>
          {timezoneOptions.map((tz) => (
            <option key={tz} value={tz}>
              {formatTimezoneLabel(tz, now)}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
