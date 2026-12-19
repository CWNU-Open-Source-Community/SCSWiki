// Only publish a small summary of the two tables. The article remains the source of truth.
export function readTimetables(markdown: string) {
  return ['夏季', '冬季'].map((season) => {
    const table = markdown.split('## ' + season + '作息')[1]?.split('## ')[0] ?? '';
    const dates = table.match(/(\d+)月(\d+)日\s*—+\s*(\d+)月(\d+)日/);
    if (!dates) throw Error('请检查 start/sh.md ' + season + '作息的起止日期');
    const [, month, day, endMonth, endDay] = dates;
    let count = 0;
    const periods = ['上午', '下午', '晚上'].map((label) => {
      const rows = table
        .split('\n')
        .map((line) => line.split('|').map((cell) => cell.trim()))
        .filter(([, time, event]) => time === label && /^第.+节课$/.test(event));
      if (!rows.length) throw Error('请检查 start/sh.md ' + season + label + '的课时');
      const first = count + 1;
      count += rows.length;
      const start = rows[0][3].split('—')[0].trim();
      const end = rows[rows.length - 1][3].split('—')[1].trim();
      return { label, first, last: count, start, end };
    });
    return {
      season,
      dates: month + '月' + day + '日 – ' + endMonth + '月' + endDay + '日',
      start: Number(month) * 100 + Number(day),
      end: Number(endMonth) * 100 + Number(endDay),
      periods,
    };
  });
}

export type Timetables = ReturnType<typeof readTimetables>;

export function currentTerm(tables: Timetables, now: Date) {
  const date = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(now);
  const day =
    Number(date.find((part) => part.type === 'month')!.value) * 100 +
    Number(date.find((part) => part.type === 'day')!.value);
  return (
    tables.find(({ start, end }) =>
      start <= end ? day >= start && day <= end : day >= start || day <= end,
    ) ?? tables[0]
  );
}
