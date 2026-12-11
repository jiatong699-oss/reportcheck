// Text files in the encodings people actually save them in: UTF-8 (with or without BOM), UTF-16, and the Chinese
// legacy encodings GBK/GB18030 (mainland, Excel's default "CSV" there) and Big5 (Taiwan, Hong Kong). Plain module:
// site/scripts/import-test.mjs imports it directly.

export type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030' | 'big5';
export const ENCODINGS: Encoding[] = ['utf-8', 'gb18030', 'big5', 'utf-16le', 'utf-16be'];

/** Name shown to people; GB18030 is a superset of GBK and GB2312, and GBK is the name they know. */
export const encodingLabel = (e: Encoding) =>
  ({ 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16', 'utf-16be': 'UTF-16 BE', gb18030: 'GBK', big5: 'Big5' })[e];

/** The text, or null when the bytes are not valid in that encoding. */
export function decodeAs(bytes: Uint8Array, encoding: Encoding): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// Frequent characters in both scripts (simplified, then traditional forms that differ). Text decoded with the
// right encoding is full of them; the same bytes read with the wrong one give mostly rare characters.
const COMMON = new Set(
  Array.from(
    '的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心本前开但因只从想实日者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应向头文体政美相见被利什二等产或新己制身果加西月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎存未远叫台单影具罗字爱击流备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企八功包片史委乎查轻易早曾除农找装广显阿李标谈吃图念六引历首医局突专费号尽另周较注语仅考落青随选列武红响虽推势参希古众构房半节土投某案黑维革划敌致陈律足态护七兴派孩验责营星够章音跟志底站严巴例防族供效续施留讲型料终答紧黄绝奇察母京段依批群项故按河米围江织害斗双境客纪采举杀攻父苏密低朝友诉止细愿千值仍男钱破网热助倒育属坐帝限船脸职速刻乐否刚威毛状率甚独球般普怕弹校苦创假久错承印晚兰试股拿脑预谁益阳若哪微尼继送急血惊伤素药适波夜省初喜卫源食险待述陆习置居劳财环排福纳欢雷警获模充负云停木游龙树疑层冷洲冲射略范竟句室异激汉村哈策演简卡罪判担州静退既衣您宗积余痛检差富灵协角占配征修皮挥胜降阶审沉坚善妈刘读超免压银买皇养伊怀执副乱抗犯追帮宣佛岁航优怪香著田铁控税左右份穿艺背阵草脚概恶块顿敢守酒岛托央户烈洋哥索胡款靠评版宝座释景顾弟登货互付伯慢欧换闻危忙核暗姐介坏讨丽良序升监临亮露永呼味野架域沙掉括舰鱼杂误湾吉减编楚肯测败屋跑梦散温困剑渐封救贵枪缺楼县尚毫移娘朋画班智亦耳恩短掌恐遗固席松秘谢鲁遇康虑幸均销钟诗藏赶剧票损忽巨炮旧端探湖录叶春乡附吸予礼港雨板庭妇归睛饭额含顺输摇招婚脱补谓督毒油疗旅泽材灭逐莫笔亡鲜词圣择寻厂睡博勒烟授诺伦岸奥唐卖俄炸载洛健堂旁宫喝借君禁阴园谋宋避抓荣姑孙逃牙束跳顶玉镇雪午练迫爷篇肉嘴馆遍凡础洞卷坦牛宁纸诸训私庄祖丝翻暴森塔默握戏隐熟骨访弱蒙歌店鬼软典欲萨伙遭盘爸扩盖弄雄稳忘亿刺拥徒姆杨齐赛趣曲刀床迎冰虚玩析窗醒妻透购替塞努休虎扬途侵刑绿兄迅套贸毕唯谷轮库迹尤竞街促延震弃甲伟麻川申缓潜闪售灯针哲络抵朱埃抱鼓植纯夏忍页杰筑折郑贝尊吴秀混臣雅振染盛怒舞圆搞狂措姓残秋培迷诚宽宇猛摆梅毁伸摩盟末乃悲拍丁赵季度季月份增长下降同比环比收入支出利润成本销售额总计合计数量单价金额占比百分' +
      '這個們國來時為說會對過發後裡經現動進種實學還沒麼開關長問當兩頭見體機長點業從東兒條員書級變萬與義兩應氣電數將總區場際歲處計軍題據權認兵論運規標樣輕結視風寫級團聽隊離醫據強準屬鐵議錢術語環張農輸雖費歷質減異價寶報導單帶廣灣場轉滿識興講響類論葉產買賣銷額貨庫項統計營務損帳',
  ),
);

const RANGES: [number, number][] = [
  [0x4e00, 0x9fff],
  [0x3400, 0x4dbf],
  [0xf900, 0xfaff],
];
const isHan = (c: number) => RANGES.some(([a, b]) => c >= a && c <= b);

/** Share of Han characters that are common; low for text decoded with the wrong Chinese encoding. */
function commonShare(text: string): number {
  let han = 0;
  let common = 0;
  for (const ch of text) {
    if (!isHan(ch.codePointAt(0)!)) continue;
    han++;
    if (COMMON.has(ch)) common++;
  }
  return han ? common / han : 0;
}

/** UTF-16 without a BOM: most ASCII characters leave a zero byte in every other position. */
function utf16Guess(bytes: Uint8Array): Encoding | null {
  const n = Math.min(bytes.length - (bytes.length % 2), 4096);
  if (n < 4) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenZero++;
    if (bytes[i + 1] === 0) oddZero++;
  }
  const half = n / 2;
  if (oddZero > half * 0.3 && evenZero < half * 0.05) return 'utf-16le';
  if (evenZero > half * 0.3 && oddZero < half * 0.05) return 'utf-16be';
  return null;
}

/** Reads text in its most likely encoding. Throws 'unreadable_text' when no supported encoding fits. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: Encoding } {
  const bom = (a: number[]) => a.every((b, i) => bytes[i] === b);
  const pick = (encoding: Encoding, skip = 0) => {
    const text = decodeAs(bytes.subarray(skip), encoding);
    if (text === null) throw new Error('unreadable_text');
    return { text, encoding };
  };
  if (bom([0xef, 0xbb, 0xbf])) return pick('utf-8', 3);
  if (bom([0xff, 0xfe])) return pick('utf-16le', 2);
  if (bom([0xfe, 0xff])) return pick('utf-16be', 2);
  const utf16 = utf16Guess(bytes);
  if (utf16 && decodeAs(bytes, utf16) !== null) return pick(utf16);
  const utf8 = decodeAs(bytes, 'utf-8');
  if (utf8 !== null && !utf8.includes('\0')) return { text: utf8, encoding: 'utf-8' };
  const tries = (['gb18030', 'big5'] as Encoding[])
    .map((encoding) => ({ encoding, text: decodeAs(bytes, encoding) }))
    .filter((x): x is { encoding: Encoding; text: string } => x.text !== null && !x.text.includes('\0'));
  if (!tries.length) throw new Error('unreadable_text');
  tries.sort((a, b) => commonShare(b.text) - commonShare(a.text));
  return tries[0];
}
