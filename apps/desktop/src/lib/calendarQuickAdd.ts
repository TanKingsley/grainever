export interface QuickParseResult {
  title: string;
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  location: string;
  calendarName: string;
  recurrence: '' | 'daily' | 'weekly' | 'biweekly' | 'monthly';
  dateFound: boolean;
  timeFound: boolean;
  durationMinutes: number;
}

const WEEKDAY: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 0,
  天: 0,
};

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function nextWeekday(base: Date, weekday: number) {
  const cur = base.getDay();
  let diff = (weekday - cur + 7) % 7;
  if (diff === 0) diff = 7;
  return addDays(base, diff);
}

/**
 * 本地自然语言日程解析（一期不依赖模型）
 * 支持：今天/明天/后天/大后天、周X/周几/下周X、X月X日、YYYY-MM-DD、HH:MM/下午3点/3点半、
 * 1小时/30分钟/半小时、全天、@地点、#日历名、每天/每周X/每两周/每月X日
 */
export function parseQuickAdd(raw: string, now = new Date()): QuickParseResult {
  let text = ` ${raw.trim()} `;
  const base = startOfDay(now);
  let date: Date | null = null;
  let dateFound = false;
  let hour: number | null = null;
  let minute = 0;
  let timeFound = false;
  let durationMinutes = 60;
  let allDay = false;
  let location = '';
  let calendarName = '';
  let recurrence: QuickParseResult['recurrence'] = '';

  // #日历名
  const calMatch = text.match(/\s#([^\s#]+)/);
  if (calMatch) {
    calendarName = calMatch[1];
    text = text.replace(calMatch[0], ' ');
  }
  // @地点
  const locMatch = text.match(/\s@([^\s@]+)/);
  if (locMatch) {
    location = locMatch[1];
    text = text.replace(locMatch[0], ' ');
  }
  // 重复规则
  if (/每两周/.test(text)) {
    recurrence = 'biweekly';
    text = text.replace(/每两周/g, ' ');
  } else if (/每天|每日/.test(text)) {
    recurrence = 'daily';
    text = text.replace(/每天|每日/g, ' ');
  } else if (/每月\s*(\d{1,2})\s*[日号]/.test(text)) {
    const m = text.match(/每月\s*(\d{1,2})\s*[日号]/)!;
    recurrence = 'monthly';
    const day = Math.min(28, Math.max(1, Number(m[1])));
    date = new Date(base.getFullYear(), base.getMonth(), day);
    if (date < base) date = new Date(base.getFullYear(), base.getMonth() + 1, day);
    dateFound = true;
    text = text.replace(m[0], ' ');
  } else if (/每(?:周|星期|礼拜)([一二三四五六日天])/.test(text)) {
    const m = text.match(/每(?:周|星期|礼拜)([一二三四五六日天])/)!;
    recurrence = 'weekly';
    date = nextWeekday(base, WEEKDAY[m[1]]);
    dateFound = true;
    text = text.replace(m[0], ' ');
  } else if (/\bweek(?:ly)?\b/i.test(text)) {
    recurrence = 'weekly';
    text = text.replace(/\bweek(?:ly)?\b/i, ' ');
  }
  // 全天
  if (/全天/.test(text)) {
    allDay = true;
    text = text.replace(/全天/g, ' ');
  }
  // 时长
  const durH = text.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*小时/);
  if (durH) {
    durationMinutes = Math.round(Number(durH[1]) * 60);
    text = text.replace(durH[0], ' ');
  } else {
    const durM = text.match(/(\d+)\s*分钟/);
    if (durM) {
      durationMinutes = Number(durM[1]);
      text = text.replace(durM[0], ' ');
    } else if (/半小时/.test(text)) {
      durationMinutes = 30;
      text = text.replace(/半小时/g, ' ');
    }
  }

  // 日期
  if (!dateFound) {
    const ymd = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    const slash = !ymd ? text.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?=\s|$)/) : null;
    const md = !ymd && !slash ? text.match(/(\d{1,2})月(\d{1,2})[日号]?/) : null;
    if (ymd) {
      date = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
      dateFound = true;
      text = text.replace(ymd[0], ' ');
    } else if (slash) {
      const y = base.getFullYear();
      date = new Date(y, Number(slash[1]) - 1, Number(slash[2]));
      if (date < base) date = new Date(y + 1, Number(slash[1]) - 1, Number(slash[2]));
      dateFound = true;
      text = text.replace(slash[0], ' ');
    } else if (md) {
      const y = base.getFullYear();
      date = new Date(y, Number(md[1]) - 1, Number(md[2]));
      if (date < base) date = new Date(y + 1, Number(md[1]) - 1, Number(md[2]));
      dateFound = true;
      text = text.replace(md[0], ' ');
    } else if (/大后天/.test(text)) {
      date = addDays(base, 3);
      dateFound = true;
      text = text.replace(/大后天/g, ' ');
    } else if (/后天/.test(text)) {
      date = addDays(base, 2);
      dateFound = true;
      text = text.replace(/后天/g, ' ');
    } else if (/明天|明日/.test(text)) {
      date = addDays(base, 1);
      dateFound = true;
      text = text.replace(/明天|明日/g, ' ');
    } else if (/今天|今日/.test(text)) {
      date = base;
      dateFound = true;
      text = text.replace(/今天|今日/g, ' ');
    } else if (/下(?:周|星期|礼拜)([一二三四五六日天])/.test(text)) {
      const m = text.match(/下(?:周|星期|礼拜)([一二三四五六日天])/)!;
      const nd = nextWeekday(base, WEEKDAY[m[1]]);
      date = addDays(nd, 7);
      dateFound = true;
      text = text.replace(m[0], ' ');
    } else if (/(?:周|星期|礼拜)([一二三四五六日天])/.test(text)) {
      const m = text.match(/(?:周|星期|礼拜)([一二三四五六日天])/)!;
      date = nextWeekday(base, WEEKDAY[m[1]]);
      dateFound = true;
      text = text.replace(m[0], ' ');
    }
  }

  // 时间
  const periodMap = (period: string | undefined, h: number) => {
    let hh = h;
    if (period && /下午|傍晚|晚上|今晚|明晚/.test(period) && hh < 12) hh += 12;
    if (period && /凌晨|早上|上午/.test(period) && hh === 12) hh = 0;
    return hh;
  };
  const cnNum = (s: string): number => {
    if (/^\d+$/.test(s)) return Number(s);
    const digit: Record<string, number> = {
      零: 0,
      〇: 0,
      一: 1,
      二: 2,
      两: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
    };
    if (s === '十') return 10;
    if (s.includes('十')) {
      const [a, b] = s.split('十');
      return (a ? digit[a] ?? 0 : 1) * 10 + (b ? digit[b] ?? 0 : 0);
    }
    return digit[s] ?? NaN;
  };
  const timeWithPeriod = text.match(
    /(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|明晚)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{1,2})|点\s*(半|(?:(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*分?)?)?)\s*(am|pm)?/i,
  );
  const plainColon = !timeWithPeriod ? text.match(/(?:^|\s)(\d{1,2})[:：](\d{2})(?=\s|$)/) : null;
  if (timeWithPeriod && !/日|号|月/.test(timeWithPeriod[0])) {
    const period = timeWithPeriod[1];
    let hh = cnNum(timeWithPeriod[2]);
    let mm = 0;
    if (timeWithPeriod[3]) mm = Number(timeWithPeriod[3]);
    else if (timeWithPeriod[4] === '半') mm = 30;
    else if (timeWithPeriod[5]) mm = cnNum(timeWithPeriod[5]);
    const ampm = timeWithPeriod[6]?.toLowerCase();
    if (ampm === 'pm' && hh < 12) hh += 12;
    if (ampm === 'am' && hh === 12) hh = 0;
    hh = periodMap(period, hh);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      hour = hh;
      minute = mm;
      timeFound = true;
      // 今晚/明晚 自带日期
      if (!dateFound && period === '今晚') {
        date = base;
        dateFound = true;
      } else if (!dateFound && period === '明晚') {
        date = addDays(base, 1);
        dateFound = true;
      }
      text = text.replace(timeWithPeriod[0], ' ');
    }
  } else if (plainColon) {
    const hh = Number(plainColon[1]);
    const mm = Number(plainColon[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      hour = hh;
      minute = mm;
      timeFound = true;
      text = text.replace(plainColon[0], ' ');
    }
  }

  // 标题：去掉多余标点
  const title = text
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，。:：-]+|[\s,，。:：-]+$/g, '')
    .trim();

  let start: Date | null = null;
  let end: Date | null = null;
  if (allDay || !timeFound) {
    const d = date ?? base;
    start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    end = addDays(start, 1);
  } else {
    const d = date ?? base;
    start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour ?? 9, minute, 0, 0);
    end = new Date(start.getTime() + Math.max(1, durationMinutes) * 60000);
  }

  return {
    title: title || '新日程',
    start,
    end,
    allDay: allDay || !timeFound,
    location,
    calendarName,
    recurrence,
    dateFound,
    timeFound,
    durationMinutes,
  };
}
