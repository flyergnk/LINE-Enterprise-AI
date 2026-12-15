// F3 檢查層指令（version 結構檢查、check_state、check_result，含圖片、檔案的結果檢查）；LineUia 的 partial class。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Automation;

internal static partial class LineUia {
  // ---------------- 環境檢查（白名單檢查點） ----------------

  static List<object> CheckStructure(Profile profile, Scene scene) {
    var results = new List<object>();
    var failed = new List<string>();
    foreach (Checkpoint c in profile.Checkpoints) {
      if (c.Window == "main") {
        results.Add(Evaluate(c, scene.Main, failed));
      } else {
        foreach (WindowTree t in scene.ChatWindows) results.Add(Evaluate(c, t, failed));
      }
    }
    if (failed.Count > 0) throw new UiaFailure("uia_structure_mismatch").With("failed", failed).With("checkpoints", results);
    return results;
  }

  static Dictionary<string, object> Evaluate(Checkpoint c, WindowTree tree, List<string> failed) {
    var r = new Dictionary<string, object>();
    r["id"] = c.Id;
    r["window"] = tree.Kind;
    if (c.AppliesIf != null && !tree.Nodes.Exists(delegate (Node n) { return c.AppliesIf.IsMatch(n.Chain); })) {
      r["status"] = "not_applicable";
      return r;
    }
    List<Node> selected = tree.Nodes.FindAll(delegate (Node n) { return Matches(c.Select, n); });
    string reason = null;
    if ((c.Count >= 0 && selected.Count != c.Count) || (c.MinCount >= 0 && selected.Count < c.MinCount)) reason = "count";
    foreach (Node n in selected) {
      if (reason != null) break;
      if (c.ControlType != null && n.ControlType != c.ControlType) { reason = "control_type"; break; }
      foreach (string pattern in c.Patterns) {
        bool has = pattern == "InvokePattern" ? n.HasInvoke : pattern == "WindowPattern" ? n.HasWindow : n.HasSelection;
        if (!has) { reason = "pattern"; break; }
      }
      if (reason == null && c.NameNonEmpty && LiveName(n).Length == 0) reason = "name_empty";
    }
    r["status"] = reason == null ? "pass" : "fail";
    r["matched"] = selected.Count;
    if (reason != null) {
      r["reason"] = reason;
      if (!failed.Contains(c.Id)) failed.Add(c.Id);
    }
    return r;
  }

  /// <summary>
  /// 訊息清單是否在最後「新增」了一項（純函式）：項目數剛好多一項，而且送鍵前的最後一項現在是倒數第二項（往前移了一格）。
  /// 捲動或虛擬化換掉清單內容時，送鍵前的最後一項不會剛好在倒數第二項，不算新增（第 1 輪審查 P1-3）。
  /// 項目數不變時，「新增一項、最前面一項被移出」和「往下捲一格」無法區分，不算新增（回 unknown；第 2 輪審查 P1-3）。
  /// </summary>
  /// 跨日後的第一則：LINE 先插入一個日期分隔項目（Name 符合白名單 dateSeparator，例如「2026年12月9日」）再插入訊息，
  /// 項目數多兩項。這時倒數第二項要是日期分隔、倒數第三項要是送鍵前的最後一項（測試電腦 M5 §4.A 實測，2026-12-09）。
  internal static bool Appended(int beforeCount, string beforeLast, int afterCount, string afterPrev2, string afterPrev, string afterLast,
      NameFormat format) {
    if (afterLast == null) return false;
    if (afterCount == beforeCount + 1) return String.Equals(afterPrev, beforeLast, StringComparison.Ordinal);
    return afterCount == beforeCount + 2 && IsDateSeparator(afterPrev, format) && String.Equals(afterPrev2, beforeLast, StringComparison.Ordinal);
  }

  internal static bool IsDateSeparator(string name, NameFormat format) {
    return name != null && format.DateSeparator != null && format.DateSeparator.IsMatch(name);
  }

  /// <summary>
  /// 訊息項目 Name 是不是自己傳的這段文字（純函式）：完整等於「text, 時間」或「text, 時間, 已讀」（F3〈同名聊天室〉第 3 項的自己傳的格式；
  /// 時間欄、已讀欄的格式在白名單 nameFormat）。對方傳的是「寄件者, 內容, 時間」，多一欄，所以不會相符（第 1 輪審查 P1-2）；
  /// 唯一的例外是 text 本身就是「寄件者, 內容」的樣子，F3 已寫明。LINE 去掉頭尾空白時也接受。
  /// </summary>
  internal static bool IsOwnMessage(string name, string text, NameFormat format) {
    foreach (string body in new string[] { text, text.Trim() }) {
      string prefix = body + format.Separator;
      if (body.Length == 0 || !name.StartsWith(prefix, StringComparison.Ordinal)) continue;
      string[] fields = name.Substring(prefix.Length).Split(new string[] { format.Separator }, StringSplitOptions.None);
      if (fields.Length == 1 && format.TimeLabel.IsMatch(fields[0])) return true;
      if (fields.Length == 2 && format.TimeLabel.IsMatch(fields[0]) && format.ReadLabel.IsMatch(fields[1])) return true;
    }
    return false;
  }

  /// <summary>
  /// 結果檢查一輪的判斷（純函式）。value＝輸入框 Value（讀不到為 null）；afterCount／afterPrev／afterLast＝訊息清單（afterCount 讀不到為 null）。
  /// 回傳 sent、failed、unknown；null＝下一輪再讀。
  /// - sent：輸入框是空的，訊息清單在最後新增了一項（Appended），而且那一項是自己傳的這段文字（IsOwnMessage）。
  /// - failed：時限到了，輸入框還是 text。這只是「可能沒送出」：CheckResult 還要清空並觀察一段時間，確認清單沒有變化才回 failed。
  /// - unknown：時限到了，其他情況（輸入框空了但看不出新增的是這則、輸入框是別的文字、讀不到）。不重試。
  /// </summary>
  /// inputText＝送鍵前輸入框的 Value（F3〈標註〉：標註換成 U+FFFC；沒有標註時等於 text）。
  internal static string DecideSendResult(string value, string text, string inputText, int beforeCount, string beforeLast, int? afterCount,
      string afterPrev2, string afterPrev, string afterLast, bool timedOut, NameFormat format) {
    if (value != null && afterCount.HasValue && value.Length == 0
        && Appended(beforeCount, beforeLast, afterCount.Value, afterPrev2, afterPrev, afterLast, format) && IsOwnMessage(afterLast, text, format)) return "sent";
    if (!timedOut) return null;
    return value != null && String.Equals(value, inputText, StringComparison.Ordinal) ? "failed" : "unknown";
  }

  // 狀態檢查：定位、輸入框是空的。不改變畫面；草稿不讀出、不清除。
  static Dictionary<string, object> CheckState(Profile profile, Scene scene, string title, string version) {
    InputTarget t = LocateInput(profile, scene, title);
    if (InputValue(t).Length != 0) throw new UiaFailure("uia_state_draft_present");
    Dictionary<string, object> r = Ok();
    r["version"] = version;
    r["window"] = t.Chat.Window;
    r["inputFocused"] = t.Input.Element.Current.HasKeyboardFocus;
    return r;
  }

  // 結果檢查：每 pollMs 重新取得畫面、定位、讀輸入框與訊息清單，交給 DecideSendResult。讀不到（畫面切換、使用者切走聊天室）
  // 就下一輪再讀，時限到了是 unknown。
  // DecideSendResult 回 failed（時限到了輸入框還是 text）時：只在內容還是 text 時清空（不讓這段文字留在輸入框被之後的 Enter 送出），
  // 再等 settleMs，輸入框是空的、訊息清單和送鍵前完全相同，才回 failed；否則是 unknown（Enter 可能在讀取和清空之間生效，
  // 而清單還沒更新，第 1 輪審查 P1-4）。不論 failed 或 unknown，呼叫者都不重送（F4〈送出規則〉）。
  static Dictionary<string, object> CheckResult(Profile profile, LineProcess line, string title, string text, string inputText, int beforeCount,
      string beforeLast, int timeoutMs, int pollMs, int settleMs) {
    Stopwatch watch = Stopwatch.StartNew();
    string result;
    InputTarget last = null;
    while (true) {
      bool timedOut = watch.ElapsedMilliseconds >= timeoutMs;
      string value = null, afterPrev2 = null, afterPrev = null, afterLast = null;
      int? afterCount = null;
      last = null;
      try {
        InputTarget t = LocateInput(profile, Observe(line, profile), title);
        value = InputValue(t);
        afterCount = MessageSnapshot(profile, t.Chat.Tree, out afterPrev2, out afterPrev, out afterLast);
        last = t;
      } catch (UiaFailure) {
        value = null;
      } catch (ElementNotAvailableException) {
        value = null;
      }
      result = DecideSendResult(value, text, inputText, beforeCount, beforeLast, afterCount, afterPrev2, afterPrev, afterLast, timedOut, profile.Format);
      if (result != null) break;
      Thread.Sleep(pollMs);
    }
    bool cleared = false;
    if (result == "failed") {
      result = "unknown";
      cleared = last != null && ClearOwnText(last, inputText);
      if (cleared) {
        Thread.Sleep(settleMs);
        try {
          InputTarget t = LocateInput(profile, Observe(line, profile), title);
          string afterPrev, afterLast;
          int afterCount = MessageSnapshot(profile, t.Chat.Tree, out afterPrev, out afterLast);
          if (InputValue(t).Length == 0 && afterCount == beforeCount && String.Equals(afterLast, beforeLast, StringComparison.Ordinal)) result = "failed";
        } catch (UiaFailure) {
        } catch (ElementNotAvailableException) {
        }
      }
    }
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["result"] = result;
    r["cleared"] = cleared;
    return r;
  }

  /// <summary>
  /// 訊息清單是否剛好插入了一項（純函式，圖片、檔案用）：項目數剛好多一項，送出前的最後幾項（beforeTail）在送出後的最後幾項（afterTail，
  /// 要多一項）裡面，去掉某一個位置的一項後完全相同。新項目通常在最後；清單尾端有固定的送失敗項目時，新項目插在它們前面（T6.3 實測）。
  /// 捲動或虛擬化換掉內容時尾端不會吻合，不算插入。插在尾端最前面的位置不算（和載入一則舊訊息相同）；
  /// 尾端有重複的 Name 時，載入舊訊息仍可能剛好吻合，F3 寫明。
  /// </summary>
  internal static bool InsertedOne(int beforeCount, List<string> beforeTail, int afterCount, List<string> afterTail) {
    return InsertedAt(beforeCount, beforeTail, afterCount, afterTail) >= 0;
  }

  // InsertedOne 的插入位置（afterTail 的索引）；不是剛好插入一項時回 -1。
  static int InsertedAt(int beforeCount, List<string> beforeTail, int afterCount, List<string> afterTail) {
    if (beforeTail == null || afterTail == null || afterCount != beforeCount + 1 || afterTail.Count != beforeTail.Count + 1) return -1;
    // 快照要完整：尾端長度必須是 min(項目數, MediaTailSize)（第 2 輪審查 P2）。
    if (beforeTail.Count != Math.Min(beforeCount, MediaTailSize)) return -1;
    // 插在最前面（skip = 0）和「往上捲動載入一則舊訊息」無法區分，不算（第 2 輪審查 P1）；清單原本是空的才允許。
    int lowest = beforeTail.Count == 0 ? 0 : 1;
    for (int skip = afterTail.Count - 1; skip >= lowest; skip--) {
      bool same = true;
      for (int i = 0, j = 0; i < afterTail.Count; i++) {
        if (i == skip) continue;
        if (!String.Equals(afterTail[i], beforeTail[j], StringComparison.Ordinal)) { same = false; break; }
        j++;
      }
      if (same) return skip;
    }
    return -1;
  }

  /// <summary>
  /// 跨日後的第一則圖片、檔案（純函式）：項目數多兩項，afterTail（最後 beforeTail.Count + 2 項）去掉一個日期分隔項目後剛好插入一項，
  /// 而且日期分隔就在新項目的前一格（Appended 的跨日規則，媒體版）。
  /// </summary>
  internal static bool InsertedOneAfterDateSeparator(int beforeCount, List<string> beforeTail, int afterCount, List<string> afterTail, NameFormat format) {
    if (beforeTail == null || afterTail == null || afterCount != beforeCount + 2 || afterTail.Count != beforeTail.Count + 2) return false;
    for (int k = 0; k < afterTail.Count; k++) {
      if (!IsDateSeparator(afterTail[k], format) || beforeTail.Contains(afterTail[k])) continue;
      var reduced = new List<string>(afterTail);
      reduced.RemoveAt(k);
      if (InsertedAt(beforeCount, beforeTail, afterCount - 1, reduced) == k) return true;
    }
    return false;
  }

  /// <summary>
  /// 圖片、檔案的結果檢查一輪的判斷（純函式）。draftValue＝圖片草稿（檔案為 null）。afterTail＝送出後最後 MediaTailSize + 1 項。
  /// - failed：出現過 AlertWindow（已關閉）。超過上限時清單會多一個 UIA 和成功相同的失敗項目，所以提示視窗優先（T6.2）。
  /// - sent：輸入框是空的、訊息清單剛好插入一項（InsertedOne），而且已經觀察滿 alertWatchMs（watchDone）沒有提示視窗。
  ///   圖片、檔案的訊息項目 Name 格式沒有實測，不比對內容；同一瞬間對方傳來一則時可能誤判，F3 寫明。
  /// - 時限到了：圖片草稿還在輸入框是 failed（CheckMediaResult 還要清空並觀察），其他是 unknown。
  /// </summary>
  internal static string DecideMediaResult(string value, string draftValue, int beforeCount, List<string> beforeTail, int? afterCount,
      List<string> afterTail, bool alertSeen, bool watchDone, bool timedOut, NameFormat format) {
    if (alertSeen) return "failed";
    // afterTail 是最後 beforeTail.Count + 2 項（跨日判斷用）；一般情況只看最後 beforeTail.Count + 1 項。
    List<string> tail1 = afterTail == null || beforeTail == null || afterTail.Count < beforeTail.Count + 1 ? afterTail
      : afterTail.GetRange(afterTail.Count - (beforeTail.Count + 1), beforeTail.Count + 1);
    if (value != null && value.Length == 0 && afterCount.HasValue && (InsertedOne(beforeCount, beforeTail, afterCount.Value, tail1)
        || InsertedOneAfterDateSeparator(beforeCount, beforeTail, afterCount.Value, afterTail, format))) {
      return watchDone ? "sent" : null;
    }
    if (!timedOut) return null;
    return draftValue != null && value != null && String.Equals(value, draftValue, StringComparison.Ordinal) ? "failed" : "unknown";
  }

  static bool SameTail(List<string> a, List<string> b) {
    if (a == null || b == null || a.Count != b.Count) return false;
    for (int i = 0; i < a.Count; i++) if (!String.Equals(a[i], b[i], StringComparison.Ordinal)) return false;
    return true;
  }

  static Dictionary<string, object> CheckMediaResult(Profile profile, LineProcess line, string title, string media, int beforeCount, List<string> beforeTail,
      int timeoutMs, int pollMs, int settleMs, int alertWatchMs) {
    string draftValue = media == "image" ? profile.ImageDraftValue : null;
    Stopwatch watch = Stopwatch.StartNew();
    string result = null;
    bool alertSeen = false, alertOpen = false;
    InputTarget last = null;
    while (true) {
      long elapsed = watch.ElapsedMilliseconds;
      string value = null, afterPrev, afterLast;
      int? afterCount = null;
      List<string> afterTail = null;
      last = null;
      try {
        Scene scene = Observe(line, profile);
        List<Node> alerts = Alerts(profile, scene);
        if (alerts.Count > 0) {
          alertSeen = true;
          // 關不掉：提示視窗還開著（可能有「傳送」鈕），結果不明，不再觀察（第 1 輪審查 P2）。
          if (!CloseAlerts(profile, line, alerts)) { alertOpen = true; result = "unknown"; break; }
        }
        InputTarget t = LocateInput(profile, scene, title);
        value = InputValue(t);
        afterCount = MessageSnapshot(profile, t.Chat.Tree, out afterPrev, out afterLast);
        afterTail = MessageTail(profile, t.Chat.Tree, beforeTail.Count + 2);
        last = t;
      } catch (UiaFailure) {
        value = null;
      } catch (ElementNotAvailableException) {
        value = null;
      }
      result = DecideMediaResult(value, draftValue, beforeCount, beforeTail, afterCount, afterTail, alertSeen,
        elapsed >= alertWatchMs, elapsed >= timeoutMs, profile.Format);
      if (result != null) break;
      Thread.Sleep(pollMs);
    }
    bool cleared = false;
    if (result == "failed" && !alertSeen) {
      result = "unknown";
      cleared = last != null && ClearOwnText(last, draftValue);
      if (cleared) {
        Thread.Sleep(settleMs);
        try {
          InputTarget t = LocateInput(profile, Observe(line, profile), title);
          string afterPrev, afterLast;
          int afterCount = MessageSnapshot(profile, t.Chat.Tree, out afterPrev, out afterLast);
          if (InputValue(t).Length == 0 && afterCount == beforeCount && SameTail(MessageTail(profile, t.Chat.Tree, beforeTail.Count), beforeTail)) {
            result = "failed";
          }
        } catch (UiaFailure) {
        } catch (ElementNotAvailableException) {
        }
      }
    }
    if (alertSeen && !alertOpen && last != null && draftValue != null) cleared = ClearOwnText(last, draftValue);
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["result"] = result;
    r["cleared"] = cleared;
    r["alert"] = alertSeen;
    r["alertOpen"] = alertOpen;
    return r;
  }
}
