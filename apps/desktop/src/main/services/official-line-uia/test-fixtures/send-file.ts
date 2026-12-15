// T6.3 送圖片與檔案的假資料。訊息 Name 都是假的。只留 LineUia --pure 契約測試用的部分。

/** 媒體結果判斷（decide_media_result）用的假訊息清單 Name。 */
export const FAKE_MEDIA_MESSAGES = {
  older: 'Fake Person A, 早安, 上午 9:00',
  failedFile: 'Fake Person B, 檔案, 上午 8:00',
  mine: 'Fake Person B, 圖片, 上午 9:01',
  other: 'Fake other',
  olderLoaded: 'Fake older loaded',
  replaced: 'Fake replaced',
  /** 剛好 8 項（MediaTailSize）的尾端。 */
  eight: Array.from({ length: 8 }, (_, i) => `Fake Person A, 訊息 ${i}, 上午 8:0${i}`),
};

/** 圖片草稿的輸入框 Value（U+FFFC + 換行）。 */
export const IMAGE_DRAFT_VALUE = '\uFFFC\n';