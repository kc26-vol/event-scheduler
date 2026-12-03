import styles from "./Availability.module.css";

export function AvailabilityClock({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [hour, minute = ""] = value.split(":");
  const hours = [...new Set(options.map((clock) => clock.slice(0, 2)))];
  const minutes = options
    .filter((clock) => clock.startsWith(hour + ":"))
    .map((clock) => clock.slice(3));

  function selectHour(next: string) {
    if (!next) return onChange("");
    if (next === "24") return onChange("24:00");
    const withMinute = next + ":" + minute;
    onChange(options.includes(withMinute) ? withMinute : next + ":");
  }

  return (
    <fieldset className={styles.clock} disabled={disabled}>
      <legend>{label}</legend>
      <div className={styles.clockParts}>
        <select
          aria-label={label + "の時"}
          value={hour}
          onChange={(event) => selectHour(event.currentTarget.value)}
        >
          <option value="">時</option>
          {hours.map((hour) => (
            <option key={hour} value={hour}>
              {hour} 時
            </option>
          ))}
        </select>
        <span aria-hidden="true">:</span>
        <select
          aria-label={label + "の分"}
          value={minute}
          disabled={!hour || hour === "24"}
          onChange={(event) => onChange(hour + ":" + event.currentTarget.value)}
        >
          <option value="">分</option>
          {minutes.map((minute) => (
            <option key={minute} value={minute}>
              {minute} 分
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}
