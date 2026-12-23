import { Solar } from 'lunar-javascript';

export interface LunarInfo {
  /** 农历月日，例如「冬月十五」「正月初一」 */
  monthDay: string;
  festivals: string[];
  jieQi: string;
  ganzhiYear: string;
  zodiac: string;
}

/** 公历日期转农历信息（离线计算，覆盖 1900-2100） */
export function lunarOf(date: Date): LunarInfo | null {
  try {
    const lunar = Solar.fromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate()).getLunar();
    const month = lunar.getMonthInChinese().replace(/^闰/, '闰');
    const day = lunar.getDayInChinese();
    return {
      monthDay: `${month}月${day}`,
      festivals: lunar.getFestivals() ?? [],
      jieQi: lunar.getJieQi() ?? '',
      ganzhiYear: lunar.getYearInGanZhi() ?? '',
      zodiac: lunar.getYearShengXiao() ?? '',
    };
  } catch {
    return null;
  }
}
