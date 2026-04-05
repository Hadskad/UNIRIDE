export function buildScheduleTimeOptions() {
  const options: string[] = [];

  for (let hour = 0; hour < 24; hour += 1) {
    for (let minute = 0; minute < 60; minute += 15) {
      options.push(formatHourMinute(hour, minute));
    }
  }

  return options;
}

function formatHourMinute(hour24: number, minute: number) {
  const period = hour24 < 12 ? "AM" : "PM";
  const hour12Base = hour24 % 12;
  const hour12 = hour12Base === 0 ? 12 : hour12Base;
  const minuteText = `${minute}`.padStart(2, "0");
  return `${hour12}:${minuteText} ${period}`;
}
