// F3〈標註〉：set_text 帶 mentions 時，把 `@名稱` 變成 LINE 的標註（LineBridge 新增；實測依據：測試電腦
// uia-survey/26.6.0.4004/mention-survey.md）。全程背景：WM_CHAR 打「@名稱」→ 讀名單（UserMentionSuggester/LcListView）→
// 名單只剩一項時背景 Enter，否則背景點那一項 → 等 Value 出現 U+FFFC → 處理 LINE 自動補的空白 → 打下一段。
// 不用項目 Invoke（沒有作用、會切前景）、SetValue（名單不會出現、會切前景）、方向鍵（讀不到反白的項目）。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;

internal static partial class LineUia {
  const int MaxMentions = 20;              // 同 LINEJS OUTGOING_MENTIONS_MAX
  const int MentionListWaitMs = 2000;      // 打完「@名稱」後等名單出現、篩選完成的上限
  const int MentionSettleMs = 300;         // 名單項目數不再變化要維持多久才判斷
  const char MentionMark = '￼';       // 輸入框裡標註標籤的字元

  internal sealed class MentionSpec {
    public Selector List;
    public Selector Item;
  }

  internal sealed class Mention {
    public int Start, End;   // text 裡「@名稱」的範圍 [Start, End)，UTF-16 位置
    public string Name;      // 成員名稱（去掉頭尾空白），和名單項目 Name 比對（不分大小寫）
  }

  // set_text 的 mentions [{start, end, name}]：依位置排序、不重疊；text[start] 是「@」；@ 後面的文字等於 name（不分大小寫）。
  internal static List<Mention> OptionalMentions(Dictionary<string, object> request, string text) {
    object raw;
    if (!request.TryGetValue("mentions", out raw) || raw == null) return null;
    object[] items = raw as object[];
    if (items == null || items.Length > MaxMentions) throw new UiaFailure("uia_argument_invalid").With("argument", "mentions");
    var result = new List<Mention>();
    int previousEnd = 0;
    foreach (object item in items) {
      Dictionary<string, object> d = item as Dictionary<string, object>;
      if (d == null) throw new UiaFailure("uia_argument_invalid").With("argument", "mentions");
      var m = new Mention();
      m.Start = RequireInt(d, "start", 0, MaxTextChars);
      m.End = RequireInt(d, "end", 1, MaxTextChars);
      m.Name = RequireString(d, "name", MaxNameChars).Trim();
      bool valid = m.Start >= previousEnd && m.End <= text.Length && m.End - m.Start == m.Name.Length + 1 && text[m.Start] == '@'
        && String.Equals(text.Substring(m.Start + 1, m.Name.Length), m.Name, StringComparison.OrdinalIgnoreCase);
      foreach (char c in m.Name) if (Char.IsControl(c)) valid = false;
      if (!valid) throw new UiaFailure("uia_argument_invalid").With("argument", "mentions");
      previousEnd = m.End;
      result.Add(m);
    }
    return result.Count == 0 ? null : result;
  }

  /// <summary>標註完成後輸入框的 Value（純函式）：每個「@名稱」換成 U+FFFC。標註後 LINE 自動補的空白和原文的空白合併。</summary>
  internal static string MentionInputValue(string text, IList<Mention> mentions) {
    var b = new System.Text.StringBuilder();
    int pos = 0;
    foreach (Mention m in mentions) {
      b.Append(text, pos, m.Start - pos).Append(MentionMark);
      pos = m.End;
    }
    return b.Append(text, pos, text.Length - pos).ToString();
  }

  // 名單裡 Name 等於 name 的項目（不分大小寫、去頭尾空白）；項目數維持 MentionSettleMs 不變才判斷（篩選還在變時不選）。
  // 符合的項目不是剛好一個 → null。total 回傳名單的項目數。
  static Node WaitMentionItem(Profile profile, LineProcess line, string title, string name, out int total) {
    Stopwatch watch = Stopwatch.StartNew();
    int lastCount = -1;
    long stableSince = 0;
    total = 0;
    while (watch.ElapsedMilliseconds < MentionListWaitMs) {
      List<Node> items = MentionItems(profile, LocateInput(profile, Observe(line, profile), title).Chat.Tree);
      if (items.Count != lastCount) { lastCount = items.Count; stableSince = watch.ElapsedMilliseconds; }
      if (items.Count > 0 && watch.ElapsedMilliseconds - stableSince >= MentionSettleMs) {
        total = items.Count;
        Node found = null;
        foreach (Node n in items) {
          if (!String.Equals(LiveName(n).Trim(), name, StringComparison.OrdinalIgnoreCase)) continue;
          if (found != null) return null;
          found = n;
        }
        return found;
      }
      Thread.Sleep(50);
    }
    return null;
  }

  static List<Node> MentionItems(Profile profile, WindowTree tree) {
    var items = new List<Node>();
    foreach (Node list in tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.Mention.List, n); })) {
      foreach (Node child in list.Children) if (Matches(profile.Mention.Item, child)) items.Add(child);
    }
    return items;
  }

  static void PostKey(IntPtr window, int vk, int downLParam, int upLParam) {
    PostMessageW(window, WmKeyDown, (IntPtr)vk, (IntPtr)downLParam);
    PostMessageW(window, WmKeyUp, (IntPtr)vk, unchecked((IntPtr)upLParam));
  }

  // 背景輸入帶標註的文字，成功時輸入框 Value 等於 MentionInputValue。失敗時清掉自己打的字，丟 UiaFailure（帶 cleared）。
  static void TypeWithMentions(Profile profile, LineProcess line, string title, InputTarget t, IntPtr window, string text,
      IList<Mention> mentions, int timeoutMs, int pollMs) {
    if (profile.Mention == null) throw new UiaFailure("uia_mention_unavailable").With("cleared", false);
    string expected = "";
    int pos = 0;
    foreach (Mention m in mentions) {
      string typed = text.Substring(pos, m.End - pos);   // 標註前的文字＋「@名稱」（照原文的大小寫）
      TypeBackground(window, typed);
      if (!WaitValue(t, expected + typed, timeoutMs, pollMs)) throw MentionFailure("uia_text_mismatch", t, window, expected + typed);
      int total;
      Node item = WaitMentionItem(profile, line, title, m.Name, out total);
      if (item == null) throw MentionFailure("uia_mention_not_found", t, window, expected + typed);
      if (total == 1) {
        PostKey(window, VkReturn, ReturnDownLParam, ReturnUpLParam);
      } else {
        System.Windows.Rect r = RectOf(item);
        if (!UsableRect(r) || !PostClickAt(window, r.X + r.Width / 2, r.Y + r.Height / 2)) {
          throw MentionFailure("uia_mention_select_failed", t, window, expected + typed);
        }
      }
      string selected = expected + text.Substring(pos, m.Start - pos) + MentionMark + " ";
      if (!WaitValue(t, selected, timeoutMs, pollMs)) throw MentionFailure("uia_mention_select_failed", t, window, expected + typed, selected);
      pos = m.End;
      if (pos < text.Length && text[pos] == ' ') {
        // 原文的空白由 LINE 自動補的空白代替。
        pos++;
        expected = selected;
      } else {
        expected = selected.Substring(0, selected.Length - 1);
        PostKey(window, VkBack, 0x000E0001, unchecked((int)0xC00E0001));
        if (!WaitValue(t, expected, timeoutMs, pollMs)) throw MentionFailure("uia_mention_select_failed", t, window, selected);
      }
    }
    string rest = text.Substring(pos);
    TypeBackground(window, rest);
    if (!WaitValue(t, expected + rest, timeoutMs, pollMs)) throw MentionFailure("uia_text_mismatch", t, window, expected + rest);
  }

  // 清掉自己打的字：輸入框內容是任一個預期字串的子序列才清（背景 Backspace；標註標籤一下就刪掉）。
  static UiaFailure MentionFailure(string code, InputTarget t, IntPtr window, params string[] expected) {
    bool cleared = false;
    try {
      string value = InputValue(t);
      foreach (string e in expected) {
        if (!IsSubsequence(value, e)) continue;
        cleared = ClearOwnTextBackground(t, window, e);
        break;
      }
    } catch (Exception) {
      cleared = false;
    }
    return new UiaFailure(code).With("cleared", cleared).With("mode", "background");
  }
}
