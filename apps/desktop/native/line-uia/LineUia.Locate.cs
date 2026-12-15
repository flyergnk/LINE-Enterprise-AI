// F3 定位層指令（find_chat、open_chat、current_title、read_messages）；LineUia 的 partial class。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal static partial class LineUia {
  internal sealed class ChatItemInfo {
    public bool ExactName;
    public string ChatName;   // 確定的聊天室名稱（= title）；名稱邊界不確定時為 null。open_chat 只接受 ChatName == title 的候選
    public int? UnreadCount;
    public int? MemberCount;
    public string DateLabel;
  }

  /// <summary>
  /// 聊天清單項目 Name（「名稱, 預覽, 日期」；有未讀時「名稱, 未讀數, 預覽, 日期」；群組多「N人」欄）
  /// 第一欄等於 title 時回傳解析結果，否則回 null。title 本身可以含分隔字串。
  /// 這裡不拆預覽；find_chat 另外回傳原始 Name（itemName），預覽由呼叫者照 F3〈同名聊天室〉剝出比對。
  /// T9.2：呼叫者傳入聊天室種類（kind）時，人數欄格式與結尾多出的欄數（社群說明）照白名單的種類設定；
  /// 欄數不夠拿掉結尾欄時，名稱不確定（ChatName = null）。kind 為 null 時照 nameFormat（T9.2 之前的行為）。
  /// 種類沒有自己的人數欄（個人）時仍用 nameFormat 的人數欄：清單上其他聊天室（例如同名群組）的「N人」照樣辨認，
  /// 同名排除與名稱不確定的判斷和沒傳種類時相同。
  /// </summary>
  internal static ChatItemInfo ParseChatItem(string name, string title, NameFormat f, ChatTypeKind kind) {
    if (name == null || title == null) return null;
    var info = new ChatItemInfo();
    if (name == title) { info.ExactName = true; info.ChatName = title; return info; }
    string prefix = title + f.Separator;
    if (!name.StartsWith(prefix, StringComparison.Ordinal)) return null;
    string[] fields = name.Substring(prefix.Length).Split(new string[] { f.Separator }, StringSplitOptions.None);
    Regex memberCount = kind == null || kind.ListMemberCount == null ? f.MemberCount : kind.ListMemberCount;
    if (kind != null && kind.ListTrailingFields > 0) {
      if (fields.Length <= kind.ListTrailingFields) return info;
      Array.Resize(ref fields, fields.Length - kind.ListTrailingFields);
    }
    int last = fields.Length - 1;
    // T8.2：英文介面的日期「December 8, 2026」本身含分隔字串，佔兩欄。先決定日期佔幾欄，再判斷未讀數：
    // 最後兩欄合起來符合 SplitDateLabel，而且前面至少還有一欄 → 日期佔兩欄。
    string splitDate = f.SplitDateLabel != null && fields.Length >= 3
      ? fields[last - 1] + f.Separator + fields[last] : null;
    int dateSpan = splitDate != null && f.SplitDateLabel.IsMatch(splitDate) ? 2 : 1;
    int start = 0;
    // 未讀數欄後面至少還要有一欄預覽和日期欄
    if (fields.Length - dateSpan >= 2) {
      int? unread = CountOf(f.UnreadCount, fields[0]);
      if (unread.HasValue) { info.UnreadCount = unread; start = 1; }
    }
    int memberAt = -1;
    if (kind != null && kind.ListMemberFirst) {
      // T9.2：人數欄只在名稱後面第一欄，或未讀數後面（社群「名稱, [未讀數, ]N, 預覽, 日期, 說明」；人數和未讀數都是純數字）。
      // 預覽裡的數字欄不會被當成人數（第 1 輪審查 P2）。
      // 前兩欄都是數字、後面還有預覽欄與日期欄時，「未讀數, 人數, 預覽」和「人數, 以數字開頭的預覽」分不出來（第 2 輪審查 P2）：
      // 兩種讀法的名稱都是 title，人數和未讀數不確定，都不回傳。第二欄不是數字時，第一欄就是人數。
      info.UnreadCount = null;
      start = 0;
      bool twoNumbers = fields.Length - dateSpan >= 3 && CountOf(f.UnreadCount, fields[0]).HasValue && CountOf(memberCount, fields[1]).HasValue;
      int? first = fields.Length - dateSpan >= 1 ? CountOf(memberCount, fields[0]) : null;
      if (!twoNumbers && first.HasValue) { info.MemberCount = first; memberAt = 0; }
    } else {
      for (int i = start; i < fields.Length - (dateSpan - 1); i++) {
        int? members = CountOf(memberCount, fields[i]);
        if (members.HasValue) { info.MemberCount = members; memberAt = i; break; }
      }
    }
    if (dateSpan == 2) info.DateLabel = splitDate;
    else if (fields.Length - start >= 2 && memberAt != last) info.DateLabel = fields[last];
    // 聊天室名稱：沒有「N人」欄，或「N人」欄緊接在 title（與未讀數）後面 → 名稱就是 title。
    // 「N人」欄前面還有其他欄位 → 那些欄位可能是未命名群組的成員（T5.1 同名實測：第一個成員和 title 同名的未命名群組），
    // 也可能是含分隔字串的預覽；分不出來，所以名稱不確定（null），不回傳那些欄位（F3：不讀訊息內容），open_chat 拒絕開啟。
    info.ChatName = memberAt > start ? null : title;
    return info;
  }

  /// <summary>
  /// 標題列 LcButton 的 Name 是 HTML 編碼過的（名稱的「&amp;」讀成「&amp;amp;」），聊天清單的 Name 不是。
  /// 讀到標題時先解碼，之後的比對和回傳都用原本的名稱。
  /// </summary>
  internal static string TitleBarName(string raw) {
    return raw == null ? null : System.Net.WebUtility.HtmlDecode(raw);
  }

  /// <summary>目前聊天室標題和預期名稱的比對：exact（相同）、group_suffix（預期名稱後面只多一欄「N人」）、none。</summary>
  internal static string MatchTitle(string current, string expected, NameFormat f) {
    if (current == null || expected == null) return "none";
    if (current == expected) return "exact";
    string prefix = expected + f.Separator;
    if (!current.StartsWith(prefix, StringComparison.Ordinal)) return "none";
    string rest = current.Substring(prefix.Length);
    if (rest.IndexOf(f.Separator, StringComparison.Ordinal) >= 0) return "none";
    return CountOf(f.MemberCount, rest).HasValue ? "group_suffix" : "none";
  }

  /// <summary>
  /// 聊天室類型：標題列通話鈕的 Name（LINE 介面文字，不是使用者取的名稱）。1:1＝「撥號」，群組＝「開始通話」
  /// （research-filter-group.md B）。其他（含沒有通話鈕）回 unknown。
  /// </summary>
  internal static string ChatKindOf(string callButtonName, Profile p) {
    if (callButtonName == null) return "unknown";
    if (p.ChatKindOneToOne.Contains(callButtonName)) return "one_to_one";
    if (p.ChatKindGroup.Contains(callButtonName)) return "group";
    return "unknown";
  }

  /// <summary>
  /// open_chat Invoke 前的判斷。輸入是每個已開聊天室標題的比對結果（exact、group_suffix、none、unknown＝標題讀不到）。
  /// 有相符的 → 回傳它的位置（呼叫者回 uia_open_title_preexisting，不 Invoke）；有標題讀不到的 → uia_open_title_unknown
  /// （無法排除它是相符的聊天室，第 4 輪審查 P1）；都不相符 → -1，可以 Invoke。
  /// </summary>
  internal static int DecideBeforeOpen(IList<string> matches) {
    for (int i = 0; i < matches.Count; i++) if (matches[i] == "exact" || matches[i] == "group_suffix") return i;
    if (matches.Contains("unknown")) throw new UiaFailure("uia_open_title_unknown");
    return -1;
  }

  /// <summary>
  /// open_chat Invoke 後每一輪的判斷。輸入是每個已開聊天室的比對結果與 chatKind（同 DecideBeforeOpen）。
  /// 回傳成功的那一個的位置；-1 = 下一輪再讀。相符超過一個 → uia_open_title_ambiguous（無法確定是這次開啟的候選）；
  /// 有標題讀不到的 → -1（資料不完整時不宣告唯一相符）；group_suffix 但 chatKind 是 one_to_one → uia_chat_kind_mismatch
  /// （名稱本身帶「, N人」的 1:1）；group_suffix 但 chatKind 還是 unknown → -1（通話鈕還沒出現）。
  /// </summary>
  internal static int DecideOpened(IList<string> matches, IList<string> kinds) {
    int found = -1, count = 0;
    for (int i = 0; i < matches.Count; i++) {
      if (matches[i] == "exact" || matches[i] == "group_suffix") { found = i; count++; }
    }
    if (count > 1) throw new UiaFailure("uia_open_title_ambiguous").With("matched", count);
    if (count == 0 || matches.Contains("unknown")) return -1;
    if (matches[found] != "group_suffix") return found;
    if (kinds[found] == "one_to_one") throw new UiaFailure("uia_chat_kind_mismatch");
    return kinds[found] == "group" ? found : -1;
  }

  static int? CountOf(Regex pattern, string field) {
    Match m = pattern.Match(field);
    int value;
    // 社群清單的人數有千分位（「2,145」）：去掉逗號再轉數字。
    if (!m.Success || !Int32.TryParse(m.Groups[1].Value.Replace(",", ""), out value)) return null;
    return value;
  }

  static Dictionary<string, object> InfoFields(Dictionary<string, object> r, ChatItemInfo info) {
    r["exactName"] = info.ExactName;
    r["chatName"] = info.ChatName;
    r["isGroup"] = info.MemberCount.HasValue;
    r["memberCount"] = info.MemberCount;
    r["unreadCount"] = info.UnreadCount;
    r["dateLabel"] = info.DateLabel;
    return r;
  }

  // ---------------- 指令 ----------------

  static List<Node> ChatListItems(Profile profile, Scene scene) {
    RequireChatsTab(profile, scene);
    return scene.Main.Nodes.FindAll(delegate (Node n) { return Matches(profile.ChatListItem, n); });
  }

  static void RequireChatsTab(Profile profile, Scene scene) {
    if (!scene.Main.Nodes.Exists(delegate (Node n) { return profile.ChatsTab.IsMatch(n.Chain); })) throw new UiaFailure("uia_chat_tab_not_active");
  }

  // 把聊天清單篩選切回「全部」，回傳切換後重新取得的畫面。
  // 篩選狀態讀不出來（IsSelected 只跟著焦點走）；UIA Invoke、SelectionItem.Select、MSAA DoDefaultAction 都不會切換，
  // PostMessage 滑鼠訊息會被 Qt 忽略（research-filter-group.md A、research-filter-bound.md）。
  // 可行的是對「全部」SetFocus，再用 PostMessage 把空白鍵送到 LINE 主視窗 hwnd：按鍵只進 LINE 主視窗，不經過全域輸入，
  // 不會落到其他程式或個別聊天視窗。剩下的空窗是「確認焦點」到「Qt 處理按鍵」之間 LINE 主視窗內部的焦點改變
  // （例如使用者剛好點了輸入框），所以：送鍵前確認焦點在「全部」；送鍵前後比對主視窗輸入框的 Value（只比對，不輸出、
  // 不寫回），有變化就回 uia_filter_switch_failed + draftChanged；送鍵後焦點不在「全部」也回 uia_filter_switch_failed。
  // 主視窗最小化時，Qt 不更新選取和焦點：「全部」的 IsSelected 和 HasKeyboardFocus 都不會變，切換一定失敗
  // （M6 §3.A3，測試電腦實測，2026-12-09）。所以先用 SW_RESTORE 還原主視窗，再重新取得畫面。
  // 送出時 SetValue／Invoke 本來就會把 LINE 切到前景（F3），還原視窗不會多出新的可見影響。
  static Scene EnsureAllFilter(Profile profile, Scene scene, LineProcess line, int settleMs) {
    IntPtr mainWindow = MainWindowHandle(scene, line);
    if (IsIconic(mainWindow)) {
      ShowWindow(mainWindow, SwRestore);
      Stopwatch restoreWatch = Stopwatch.StartNew();
      while (IsIconic(mainWindow)) {
        if (restoreWatch.ElapsedMilliseconds >= FocusWaitMs) throw new UiaFailure("uia_filter_switch_failed").With("restored", false);
        Thread.Sleep(FocusPollMs);
      }
      Thread.Sleep(settleMs);
      scene = Observe(line, profile);
    }
    RequireChatsTab(profile, scene);
    List<Node> buttons = scene.Main.Nodes.FindAll(delegate (Node n) { return Matches(profile.FilterButton, n) && profile.FilterAllName.Contains(LiveName(n)); });
    if (buttons.Count != 1) throw new UiaFailure("uia_filter_not_found").With("matched", buttons.Count);
    AutomationElement all = buttons[0].Element;
    IntPtr window = MainWindowHandle(scene, line);
    List<string> draftsBefore = MainDrafts(profile, scene);
    try {
      all.SetFocus();
    } catch (InvalidOperationException) {
      throw new UiaFailure("uia_filter_switch_failed");
    }
    // LINE 在背景時，SetFocus 立刻返回，但焦點約 87 ms 後才到「全部」（測試電腦實測）：輪詢等焦點，最多 FocusWaitMs。
    Stopwatch focusWatch = Stopwatch.StartNew();
    while (!all.Current.HasKeyboardFocus) {
      if (focusWatch.ElapsedMilliseconds >= FocusWaitMs) throw new UiaFailure("uia_filter_switch_failed");
      Thread.Sleep(FocusPollMs);
    }
    if (!PostMessageW(window, WmKeyDown, (IntPtr)VkSpace, (IntPtr)SpaceDownLParam)) throw new UiaFailure("uia_filter_switch_failed");
    PostMessageW(window, WmKeyUp, (IntPtr)VkSpace, (IntPtr)SpaceUpLParam);
    Thread.Sleep(settleMs);
    Scene after = Observe(line, profile);
    if (!SameDrafts(draftsBefore, MainDrafts(profile, after))) throw new UiaFailure("uia_filter_switch_failed").With("draftChanged", true);
    if (!all.Current.HasKeyboardFocus) throw new UiaFailure("uia_filter_switch_failed");
    CheckStructure(profile, after);
    return after;
  }

  // 主視窗的 hwnd，並確認屬於 LINE 程序（PostMessage 只送到這個視窗）。
  static IntPtr MainWindowHandle(Scene scene, LineProcess line) {
    IntPtr window = new IntPtr(scene.Main.Nodes[0].Element.Current.NativeWindowHandle);
    uint pid;
    if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0 || !line.ProcessIds.Contains((int)pid)) throw new UiaFailure("uia_filter_switch_failed");
    return window;
  }

  // 主視窗裡輸入框（白名單 draftInput）的 Value，只用來比對送鍵前後是否相同；不回傳、不寫回。
  // 主視窗開著聊天室（有標題列）卻找不到輸入框 → 定位失敗，不能保護草稿，拒絕（第 3 輪審查 P2）。
  static List<string> MainDrafts(Profile profile, Scene scene) {
    var drafts = new List<string>();
    List<Node> inputs = scene.Main.Nodes.FindAll(delegate (Node x) { return Matches(profile.DraftInput, x); });
    bool chatOpen = scene.Main.Nodes.Exists(delegate (Node x) { return Matches(profile.ChatTitleBar, x); });
    if (chatOpen && inputs.Count == 0) throw new UiaFailure("uia_filter_switch_failed").With("draftInputFound", false);
    foreach (Node n in inputs) {
      object pattern;
      if (!n.Element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) throw new UiaFailure("uia_filter_switch_failed");
      drafts.Add(((ValuePattern)pattern).Current.Value ?? "");
    }
    return drafts;
  }

  static bool SameDrafts(List<string> before, List<string> after) {
    if (before.Count != after.Count) return false;
    for (int i = 0; i < before.Count; i++) if (!String.Equals(before[i], after[i], StringComparison.Ordinal)) return false;
    return true;
  }

  static Dictionary<string, object> FindChat(Profile profile, Scene scene, string title, ChatTypeKind kind, string version) {
    List<Node> items = ChatListItems(profile, scene);
    var candidates = new List<object>();
    for (int i = 0; i < items.Count; i++) {
      string itemName = LiveName(items[i]);
      ChatItemInfo info = ParseChatItem(itemName, title, profile.Format, kind);
      if (info == null) continue;
      var c = new Dictionary<string, object>();
      c["index"] = i;
      c["itemName"] = itemName;
      candidates.Add(InfoFields(c, info));
    }
    if (candidates.Count == 0) throw new UiaFailure("uia_chat_not_found").With("itemCount", items.Count);
    Dictionary<string, object> r = Ok();
    r["version"] = version;
    r["itemCount"] = items.Count;
    r["candidates"] = candidates;
    return r;
  }

  static Dictionary<string, object> OpenChat(Profile profile, Scene scene, LineProcess line, int index, string title, string itemName,
      ChatTypeKind kind, int timeoutMs, int pollMs, bool search, bool backgroundOnly) {
    if (search) return OpenChatBySearch(profile, scene, line, index, title, itemName, kind, timeoutMs, pollMs);
    // 清單是虛擬化的（uia-capabilities §4、§12.6）：用這次重新列舉的結果核對，不沿用 find_chat 時的元素。
    List<Node> items = ChatListItems(profile, scene);
    if (index >= items.Count) throw new UiaFailure("uia_candidate_changed").With("itemCount", items.Count);
    Node item = items[index];
    RequireOpenableCandidate(LiveName(item), title, itemName, profile, kind, items.Count);
    object pattern;
    if (!item.HasInvoke || !item.Element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) throw new UiaFailure("uia_invoke_unavailable");
    // 開啟前已經有標題相符的聊天室開著（主視窗或個別視窗）：Invoke 後無法分辨相符的是這次開啟的候選，
    // 還是原本就開著的聊天室，所以不 Invoke（第 3 輪審查 P1）。由呼叫者決定（例如 T5.2 只有一個候選時視為已開啟）。
    // 標題讀不到的已開聊天室也不能排除（第 4 輪審查 P1），一併拒絕。
    bool panelBefore;
    List<OpenTitle> before = ReadTitles(profile, scene, out panelBefore);
    int preexisting = DecideBeforeOpen(TitleMatches(before, title, profile));
    if (preexisting >= 0) throw new UiaFailure("uia_open_title_preexisting").With("window", before[preexisting].Window);
    // Invoke 前最後再讀一次 Name 並完整核對：同一列可能已經換成別的聊天室。
    RequireOpenableCandidate(LiveName(item), title, itemName, profile, kind, items.Count);
    // 0.1.21：那一列整列在清單可見範圍內、主視窗沒有最小化時，改用背景左鍵點那一列（PostMessage 到主視窗 hwnd），
    // 不碰焦點和前景（開發電腦實測 2026-12-09：前景不變、聊天室開在主視窗）。UIA Invoke 會把 LINE 拉到前景。
    // 點完的核對和 Invoke 相同（下面的標題輪詢）。清單在開啟別的聊天室後會短暫重排，所以點之前用當下的矩形再確認一次。
    string openMode;
    IntPtr mainWindow;
    try { mainWindow = MainWindowHandle(scene, line); } catch (UiaFailure) { mainWindow = IntPtr.Zero; }
    if (BackgroundClickRow(item, mainWindow)) {
      openMode = "background";
    } else {
      // 0.1.41：那一列不在可見範圍內或主視窗最小化時，先用搜尋框找同一列再背景點（搜尋結果跟著目前的篩選，
      // 0.1.40 測試電腦實測；目標在這個篩選的清單裡，搜尋一定也找得到）。搜尋不到剛好一列才退回 Invoke。
      Dictionary<string, object> searched = TryOpenBySearch(profile, scene, line, title, LiveName(item), timeoutMs, pollMs, kind);
      if (searched != null) return searched;
      if (backgroundOnly) throw new UiaFailure("uia_background_unavailable");
      openMode = "invoke";
      // Invoke 會把 LINE 拉到前景：使用者在別的程式打字也會被打斷，所以先等閒置。
      WaitIdle(GuardIdleMs, GuardIdleWaitMs);
      try {
        ((InvokePattern)pattern).Invoke();
      } catch (ElementNotAvailableException) {
        throw new UiaFailure("uia_candidate_changed").With("itemCount", items.Count);
      } catch (Exception) {
        throw new UiaFailure("uia_invoke_failed");
      }
    }
    return WaitOpened(profile, line, title, index, openMode, timeoutMs, pollMs, kind);
  }

  // 點開候選後輪詢標題，直到剛好一個已開聊天室和 title 相符（DecideOpened）。
  static Dictionary<string, object> WaitOpened(Profile profile, LineProcess line, string title, int index, string openMode, int timeoutMs, int pollMs,
      ChatTypeKind kind) {
    bool noCallButton = kind != null && kind.TitleNoCallButton;
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      Thread.Sleep(pollMs);
      try {
        bool panelSeen;
        // Invoke 前沒有任何相符或標題未知的已開聊天室，所以現在相符的是 Invoke 後才出現的；仍要求剛好一個，
        // 而且所有已開聊天室的標題都讀得到（DecideOpened）。
        List<OpenTitle> opened = ReadTitles(profile, Observe(line, profile), out panelSeen);
        List<string> matches = TitleMatches(opened, title, profile);
        var kinds = new List<string>();
        foreach (OpenTitle t in opened) kinds.Add(noCallButton && t.Kind == "unknown" ? "group" : t.Kind);
        int chosen = DecideOpened(matches, kinds);
        if (chosen >= 0) {
          Dictionary<string, object> r = Ok();
          r["version"] = line.Version;
          r["index"] = index;
          r["window"] = opened[chosen].Window;
          r["titleMatch"] = matches[chosen];
          r["chatKind"] = opened[chosen].Kind;
          r["openMode"] = openMode;
          return r;
        }
      } catch (ElementNotAvailableException) {
        // 畫面正在切換，下一輪再讀。
      }
      if (watch.ElapsedMilliseconds >= timeoutMs) throw new UiaFailure("uia_open_title_mismatch").With("openMode", openMode);
    }
  }

  // 0.1.21：背景點清單的一列。主視窗最小化、讀不到矩形、那一列不是整列落在父清單（LcListView）的可見範圍內 → false（呼叫者改用 Invoke）。
  // allowIconic（搜尋結果列，0.1.40）：最小化時用還原後的位置換算座標（ToClient），一樣背景點擊（research-chatlist-search.md B5）。
  static bool BackgroundClickRow(Node item, IntPtr window, bool allowIconic = false) {
    if (window == IntPtr.Zero || (!allowIconic && IsIconic(window))) return false;
    System.Windows.Rect row, view;
    try {
      row = item.Element.Current.BoundingRectangle;
      AutomationElement parent = TreeWalker.RawViewWalker.GetParent(item.Element);
      if (parent == null) return false;
      view = parent.Current.BoundingRectangle;
    } catch (ElementNotAvailableException) {
      return false;
    }
    if (row.IsEmpty || view.IsEmpty || row.Height < 8 || row.Width < 8) return false;
    if (row.Top < view.Top || row.Bottom > view.Bottom || row.Left < view.Left || row.Right > view.Right) return false;
    return PostClickAt(window, row.X + row.Width / 2, row.Y + row.Height / 2);
  }

  // ---------------- 聊天清單搜尋（0.1.40，research-chatlist-search.md） ----------------
  // 搜尋框背景點擊＋WM_CHAR 打名稱（不切前景，LINE 最小化也可以），結果的「聊天」區列出所有名稱相符的聊天室（含同名、不受篩選影響）。
  // 每個指令自己開始搜尋、結束時用背景 Esc 清空（finally），指令之間不留搜尋狀態。搜尋框原本有字（使用者正在用）→ uia_search_busy，不碰。
  const int SearchTypeWaitMs = 1500;
  const int SearchResultWaitMs = 4000;
  const int SearchClearWaitMs = 1000;
  const int VkEscape = 0x1B;
  const int EscapeDownLParam = 0x00010001;
  const int EscapeUpLParam = unchecked((int)0xC0010001);

  static Node SearchBox(Profile profile, Scene scene) {
    if (profile.ChatSearch == null) throw new UiaFailure("uia_search_unsupported");
    RequireChatsTab(profile, scene);
    List<Node> boxes = scene.Main.Nodes.FindAll(delegate (Node n) { return Matches(profile.ChatSearch.Box, n); });
    if (boxes.Count != 1) throw new UiaFailure("uia_search_box_not_found").With("matched", boxes.Count);
    return boxes[0];
  }

  // 搜尋框目前的 Value（每次重新列舉：輸入後搜尋框的子節點會換）。找不到回 null。
  static string SearchValue(Profile profile, LineProcess line) {
    try {
      Node box = SearchBox(profile, Observe(line, profile));
      object pattern;
      if (!box.Element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return null;
      return ((ValuePattern)pattern).Current.Value ?? "";
    } catch (UiaFailure) {
      return null;
    } catch (ElementNotAvailableException) {
      return null;
    }
  }

  static bool WaitSearchValue(Profile profile, LineProcess line, string expected, int waitMs, int pollMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      if (String.Equals(SearchValue(profile, line), expected, StringComparison.Ordinal)) return true;
      if (watch.ElapsedMilliseconds >= waitMs) return false;
      Thread.Sleep(pollMs);
    }
  }

  // 聊天清單搜尋框最多 20 個字元（UTF-16；開發電腦實測：打 21 字以上只留前 20 字）。
  const int SearchBoxMaxChars = 20;

  // 純函式：要打進搜尋框的字 = text 的前 SearchBoxMaxChars 個 UTF-16 字元；最後一個是 surrogate 前半時少取一個（不拆 emoji）。
  internal static string SearchBoxText(string text) {
    if (text == null || text.Length <= SearchBoxMaxChars) return text;
    int length = Char.IsHighSurrogate(text[SearchBoxMaxChars - 1]) ? SearchBoxMaxChars - 1 : SearchBoxMaxChars;
    return text.Substring(0, length);
  }

  // 開始搜尋：搜尋框要是空的；背景點搜尋框、逐字送 title 的前 20 字（SearchBoxText），等 Value 等於它。
  // 搜尋結果是名稱含這段字的聊天室，候選仍用完整 title 比對。回傳主視窗 hwnd（之後點結果列、清空用）。
  static IntPtr EnterSearch(Profile profile, Scene scene, LineProcess line, string title, int pollMs) {
    title = SearchBoxText(title);
    Node box = SearchBox(profile, scene);
    object pattern;
    if (!box.Element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) throw new UiaFailure("uia_search_box_not_found");
    if ((((ValuePattern)pattern).Current.Value ?? "").Length > 0) throw new UiaFailure("uia_search_busy");
    IntPtr window;
    try { window = MainWindowHandle(scene, line); } catch (UiaFailure) { throw new UiaFailure("uia_search_box_not_found"); }
    System.Windows.Rect r = box.Element.Current.BoundingRectangle;
    if (r.IsEmpty || r.Width < 40 || r.Height < 12 || Double.IsInfinity(r.X) || Double.IsInfinity(r.Y)) throw new UiaFailure("uia_search_box_not_found");
    if (!PostClickAt(window, r.X + r.Width / 2, r.Y + r.Height / 2)) throw new UiaFailure("uia_search_click_failed");
    TypeBackground(window, title);
    if (!WaitSearchValue(profile, line, title, SearchTypeWaitMs, pollMs)) {
      // 診斷（不含文字）：搜尋框實際的字數、是不是 title 的前綴（掉字）。
      string typed = SearchValue(profile, line);
      int typedLength = typed == null ? -1 : typed.Length;
      bool prefix = typed != null && title.StartsWith(typed, StringComparison.Ordinal);
      bool cleared = ClearSearch(profile, line, window, title, pollMs);
      throw new UiaFailure("uia_search_type_failed").With("searchCleared", cleared).With("typedLength", typedLength)
        .With("titleLength", title.Length).With("typedPrefix", prefix);
    }
    return window;
  }

  // 清空搜尋：背景 Esc（B4：一次就清空，清單回到原樣）；沒清空時，內容是 title 的前綴才逐字 Backspace（不刪使用者的字）。回傳是否清空。
  // afterMessageOpen（0.1.44，從「訊息」區開了聊天室）：焦點可能在聊天室裡，不送 Backspace；第 1 次 Esc 可能先關掉聊天室內的搜尋欄，
  // 所以搜尋框還讀得到字時再按一次 Esc（research-message-search.md R4：Esc 依序清主搜尋框、關聊天室內搜尋欄）。
  static bool ClearSearch(Profile profile, LineProcess line, IntPtr window, string title, int pollMs, bool afterMessageOpen = false) {
    for (int press = 0; press < (afterMessageOpen ? 2 : 1); press++) {
      string current = SearchValue(profile, line);
      if (current == "") return true;
      // 讀不到搜尋框就不按 Esc：搜尋框是空的時候按 Esc，第 1 次關掉聊天室、第 2 次把主視窗藏到系統匣
      // （research-message-search.md T1）。只在確定搜尋框有字時按。
      if (current == null) return false;
      PostMessageW(window, WmKeyDown, (IntPtr)VkEscape, (IntPtr)EscapeDownLParam);
      PostMessageW(window, WmKeyUp, (IntPtr)VkEscape, unchecked((IntPtr)EscapeUpLParam));
      if (WaitSearchValue(profile, line, "", SearchClearWaitMs, pollMs)) return true;
    }
    if (afterMessageOpen) return false;
    string value;
    for (int i = 0; i <= title.Length; i++) {
      value = SearchValue(profile, line);
      if (value == "") return true;
      if (value == null || !title.StartsWith(value, StringComparison.Ordinal)) return false;
      PostMessageW(window, WmKeyDown, (IntPtr)VkBack, (IntPtr)0x000E0001);
      PostMessageW(window, WmKeyUp, (IntPtr)VkBack, unchecked((IntPtr)(int)0xC00E0001));
      Thread.Sleep(BackspaceWaitMs);
    }
    return SearchValue(profile, line) == "";
  }

  // 純函式：區標題「<區名><separator><數量><suffix>」→ 區名與數量。
  internal static bool SearchSectionHeader(string name, ChatSearchSpec spec, string separator, out string label, out int count) {
    label = null;
    count = 0;
    if (name == null) return false;
    foreach (string suffix in spec.SectionSuffix) {
      if (!name.EndsWith(suffix, StringComparison.Ordinal)) continue;
      string head = name.Substring(0, name.Length - suffix.Length);
      int at = head.LastIndexOf(separator, StringComparison.Ordinal);
      if (at <= 0) continue;
      if (!Int32.TryParse(head.Substring(at + separator.Length), System.Globalization.NumberStyles.None,
        System.Globalization.CultureInfo.InvariantCulture, out count)) continue;
      label = head.Substring(0, at);
      return true;
    }
    return false;
  }

  // 純函式：搜尋結果各列的 Name → 聊天區的列範圍 {start, end}（不含區標題）。第一列不是區標題 → null（結果還沒出來）。
  // 第一區不是聊天區 → 空範圍（沒有名稱相符的聊天室）。聊天區列數和區標題的數量不同（收合、虛擬化少列）→ uia_search_incomplete。
  internal static int[] SearchChatRange(IList<string> names, ChatSearchSpec spec, string separator) {
    string label;
    int count;
    if (names.Count == 0 || !SearchSectionHeader(names[0], spec, separator, out label, out count)) return null;
    if (!spec.ChatsSection.Contains(label)) return new int[] { 1, 1 };
    int end = 1;
    string other;
    int otherCount;
    while (end < names.Count && !SearchSectionHeader(names[end], spec, separator, out other, out otherCount)) end++;
    if (end - 1 != count) throw new UiaFailure("uia_search_incomplete").With("expected", count).With("listed", end - 1);
    return new int[] { 1, end };
  }

  // 純函式（0.1.44）：搜尋結果各列的 Name → 區名在 labels 裡的那一區的列範圍 {start, end}（不含區標題）。
  // 第一列不是區標題 → null（結果還沒出來）。沒有這一區 → 空範圍 {0, 0}。列數和區標題的數量不同 → uia_search_incomplete。
  internal static int[] SearchSectionRange(IList<string> names, HashSet<string> labels, ChatSearchSpec spec, string separator) {
    string label;
    int count;
    if (names.Count == 0 || !SearchSectionHeader(names[0], spec, separator, out label, out count)) return null;
    int start = 0;
    while (start < names.Count) {
      SearchSectionHeader(names[start], spec, separator, out label, out count);
      int end = start + 1;
      string other;
      int otherCount;
      while (end < names.Count && !SearchSectionHeader(names[end], spec, separator, out other, out otherCount)) end++;
      if (labels.Contains(label)) {
        if (end - start - 1 != count) throw new UiaFailure("uia_search_incomplete").With("expected", count).With("listed", end - start - 1);
        return new int[] { start + 1, end };
      }
      start = end;
    }
    return new int[] { 0, 0 };
  }

  // 等搜尋結果出來而且穩定（連續兩次讀到相同的各列 Name），回傳聊天區的列。
  // enough：「聊天」區的名稱（Name）夠用了沒。搜尋結果一列一列出來（例：社群的分社群先出來、主社群第二個才出來），
  // 不夠用時繼續等到時限；時限到了回當時的列。null = 穩定就回。
  static List<Node> SearchChatRows(Profile profile, LineProcess line, int pollMs, Func<List<string>, bool> enough = null) {
    return SearchRows(profile, line, pollMs, false, delegate (List<string> names) {
      return SearchChatRange(names, profile.ChatSearch, profile.Format.Separator);
    }, enough);
  }

  // waitSection：範圍是空的（那一區還沒出現）時也繼續等到時限，時限到了才回空清單（「訊息」區可能比「聊天」區晚出來）。
  static List<Node> SearchRows(Profile profile, LineProcess line, int pollMs, bool waitSection, Func<List<string>, int[]> rangeOf,
      Func<List<string>, bool> enough = null) {
    Stopwatch watch = Stopwatch.StartNew();
    string previous = null;
    while (true) {
      Thread.Sleep(pollMs);
      try {
        List<Node> rows = ChatListItems(profile, Observe(line, profile));
        var names = new List<string>();
        foreach (Node row in rows) names.Add(LiveName(row));
        string key = String.Join("\n", names);
        int[] range = rangeOf(names);
        bool timedOut = watch.ElapsedMilliseconds >= SearchResultWaitMs;
        bool ready = range != null && (enough == null || timedOut || enough(names.GetRange(range[0], range[1] - range[0])));
        if (ready && key == previous && (!waitSection || range[1] > range[0] || timedOut)) return rows.GetRange(range[0], range[1] - range[0]);
        previous = range != null ? key : null;
      } catch (ElementNotAvailableException) {
        previous = null;
      }
      if (watch.ElapsedMilliseconds >= SearchResultWaitMs + (waitSection || enough != null ? 2 * pollMs : 0)) throw new UiaFailure("uia_search_no_result");
    }
  }

  // open_chat_by_message 的 query：非空、前後沒有空白、沒有控制字元（換行會被搜尋框吃掉，research-message-search.md R5）。
  internal static bool ValidSearchQuery(string query) {
    if (query == null || query.Length == 0 || query.Trim().Length != query.Length) return false;
    foreach (char c in query) if (Char.IsControl(c)) return false;
    return true;
  }

  // 0.1.44：用目標聊天室獨有的一句訊息開聊天室（同名聊天室用預覽分不出來時）。「訊息」區一個聊天室一列，Name 和聊天清單相同，
  // 不告訴你命中的是哪一則（research-message-search.md R1）：只要求名稱可能是 title 的列剛好一列、名稱確定，開完由呼叫者比對訊息。
  // 開啟前的核對和 OpenChatBySearch 相同（已開著相符的就不點）。結束時只清空主搜尋框；聊天室內的搜尋欄留著。
  static Dictionary<string, object> OpenChatByMessage(Profile profile, Scene scene, LineProcess line, string title, string query, ChatTypeKind kind,
      int timeoutMs, int pollMs) {
    if (profile.ChatSearch == null || profile.ChatSearch.MessagesSection == null) throw new UiaFailure("uia_search_unsupported");
    bool panelBefore;
    List<OpenTitle> before = ReadTitles(profile, scene, out panelBefore);
    int preexisting = DecideBeforeOpen(TitleMatches(before, title, profile));
    if (preexisting >= 0) throw new UiaFailure("uia_open_title_preexisting").With("window", before[preexisting].Window);
    IntPtr window = EnterSearch(profile, scene, line, query, pollMs);
    Dictionary<string, object> opened = null;
    bool clicked = false;
    try {
      List<Node> rows = SearchRows(profile, line, pollMs, true, delegate (List<string> names) {
        return SearchSectionRange(names, profile.ChatSearch.MessagesSection, profile.ChatSearch, profile.Format.Separator);
      });
      var matched = new List<int>();
      bool uncertain = false;
      for (int i = 0; i < rows.Count; i++) {
        ChatItemInfo info = ParseChatItem(LiveName(rows[i]), title, profile.Format, kind);
        if (info == null) continue;
        matched.Add(i);
        if (info.ChatName != title) uncertain = true;
      }
      if (matched.Count == 0) throw new UiaFailure("uia_chat_not_found").With("itemCount", rows.Count);
      if (matched.Count > 1 || uncertain) throw new UiaFailure("uia_search_ambiguous").With("matched", matched.Count);
      Node item = rows[matched[0]];
      RequireOpenableCandidate(LiveName(item), title, null, profile, kind, rows.Count);
      if (!BackgroundClickRow(item, window, true)) throw new UiaFailure("uia_search_click_failed");
      clicked = true;
      opened = WaitOpened(profile, line, title, matched[0], "message_search", timeoutMs, pollMs, kind);
    } finally {
      bool cleared = ClearSearch(profile, line, window, query, pollMs, clicked);
      if (opened != null) opened["searchCleared"] = cleared;
    }
    return opened;
  }

  static Dictionary<string, object> FindChatBySearch(Profile profile, Scene scene, LineProcess line, string title, ChatTypeKind kind, int pollMs) {
    IntPtr window = EnterSearch(profile, scene, line, title, pollMs);
    bool cleared = false;
    try {
      List<Node> items = SearchChatRows(profile, line, pollMs, delegate (List<string> names) {
        foreach (string n in names) if (ParseChatItem(n, title, profile.Format, kind) != null) return true;
        return false;
      });
      var candidates = new List<object>();
      for (int i = 0; i < items.Count; i++) {
        string itemName = LiveName(items[i]);
        ChatItemInfo info = ParseChatItem(itemName, title, profile.Format, kind);
        if (info == null) continue;
        var c = new Dictionary<string, object>();
        c["index"] = i;
        c["itemName"] = itemName;
        candidates.Add(InfoFields(c, info));
      }
      cleared = ClearSearch(profile, line, window, title, pollMs);
      if (candidates.Count == 0) throw new UiaFailure("uia_chat_not_found").With("itemCount", items.Count).With("searchCleared", cleared);
      Dictionary<string, object> r = Ok();
      r["version"] = line.Version;
      r["itemCount"] = items.Count;
      r["candidates"] = candidates;
      r["searchCleared"] = cleared;
      return r;
    } catch (Exception) {
      if (!cleared) ClearSearch(profile, line, window, title, pollMs);
      throw;
    }
  }

  // 用搜尋開聊天室：開啟前的核對和 OpenChat 相同（已開著相符的就不點）；index 是聊天區裡的位置（find_chat search 的結果）。
  // 只用背景點擊，不退回 Invoke。結束時清空搜尋。
  static Dictionary<string, object> OpenChatBySearch(Profile profile, Scene scene, LineProcess line, int index, string title, string itemName,
      ChatTypeKind kind, int timeoutMs, int pollMs) {
    bool panelBefore;
    List<OpenTitle> before = ReadTitles(profile, scene, out panelBefore);
    int preexisting = DecideBeforeOpen(TitleMatches(before, title, profile));
    if (preexisting >= 0) throw new UiaFailure("uia_open_title_preexisting").With("window", before[preexisting].Window);
    IntPtr window = EnterSearch(profile, scene, line, title, pollMs);
    Dictionary<string, object> opened = null;
    try {
      List<Node> items = SearchChatRows(profile, line, pollMs, delegate (List<string> names) { return names.Count > index; });
      if (index >= items.Count) throw new UiaFailure("uia_candidate_changed").With("itemCount", items.Count);
      Node item = items[index];
      RequireOpenableCandidate(LiveName(item), title, itemName, profile, kind, items.Count);
      if (!BackgroundClickRow(item, window, true)) throw new UiaFailure("uia_search_click_failed");
      opened = WaitOpened(profile, line, title, index, "search", timeoutMs, pollMs, kind);
    } finally {
      bool cleared = ClearSearch(profile, line, window, title, pollMs);
      if (opened != null) opened["searchCleared"] = cleared;
    }
    return opened;
  }

  // open_chat 退回 Invoke 前：搜尋 title，聊天區裡 Name 和 itemName 完全相同的列剛好一個才背景點它。
  // 搜尋不能用（沒有 chatSearch、搜尋框有字、搜尋失敗）或沒有剛好一列 → null（呼叫者照舊 Invoke）。點下去之後的失敗照常丟出。
  static Dictionary<string, object> TryOpenBySearch(Profile profile, Scene scene, LineProcess line, string title, string itemName,
      int timeoutMs, int pollMs, ChatTypeKind kind) {
    if (profile.ChatSearch == null) return null;
    IntPtr window;
    try { window = EnterSearch(profile, scene, line, title, pollMs); } catch (UiaFailure) { return null; }
    Dictionary<string, object> opened = null;
    try {
      List<Node> rows;
      try { rows = SearchChatRows(profile, line, pollMs, delegate (List<string> names) { return names.Contains(itemName); }); }
      catch (UiaFailure) { return null; }
      List<Node> same = rows.FindAll(delegate (Node n) { return LiveName(n) == itemName; });
      if (same.Count != 1 || !BackgroundClickRow(same[0], window, true)) return null;
      opened = WaitOpened(profile, line, title, rows.IndexOf(same[0]), "search", timeoutMs, pollMs, kind);
    } finally {
      bool cleared = ClearSearch(profile, line, window, title, pollMs);
      if (opened != null) opened["searchCleared"] = cleared;
    }
    return opened;
  }

  // 候選核對：Name 還是 title 的候選，而且聊天室名稱確定等於 title。名稱邊界不確定（chatName 為 null，例如「N人」欄前面
  // 還有欄位：可能是未命名群組的成員，也可能是含分隔字串的預覽）或名稱比 title 長 → 不 Invoke、不切換畫面。
  // T5.2：有 itemName 時（呼叫者用預覽確認過那一列），Name 必須和它完全相同；同名聊天室換了位置或預覽變了都不 Invoke。
  static void RequireOpenableCandidate(string name, string title, string itemName, Profile profile, ChatTypeKind kind, int itemCount) {
    if (itemName != null && name != itemName) throw new UiaFailure("uia_candidate_changed").With("itemCount", itemCount);
    ChatItemInfo candidate = ParseChatItem(name, title, profile.Format, kind);
    if (candidate == null) throw new UiaFailure("uia_candidate_changed").With("itemCount", itemCount);
    if (candidate.ChatName != title) throw new UiaFailure("uia_candidate_name_mismatch");
  }

  sealed class OpenTitle {
    public WindowTree Tree;
    public string Window;
    public string Title;  // 標題列沒有 Name 非空的標題按鈕時為 null
    public string Kind;   // one_to_one、group、unknown（ChatKindOf）
  }

  // 每個已開聊天室標題和 title 的比對：exact、group_suffix、none；標題讀不到為 unknown。
  static List<string> TitleMatches(List<OpenTitle> opened, string title, Profile profile) {
    var matches = new List<string>();
    foreach (OpenTitle t in opened) matches.Add(t.Title == null ? "unknown" : MatchTitle(t.Title, title, profile.Format));
    return matches;
  }

  // 目前聊天室標題 = ChatMessagePanel 標題列（第一個 LcWidget）中第一個 Name 非空的 LcButton（F3〈實測〉第 4 項：Keep筆記的第一個按鈕沒有 Name）。
  static List<OpenTitle> ReadTitles(Profile profile, Scene scene, out bool panelSeen) {
    panelSeen = false;
    var titles = new List<OpenTitle>();
    var trees = new List<WindowTree>();
    trees.Add(scene.Main);
    trees.AddRange(scene.ChatWindows);
    foreach (WindowTree tree in trees) {
      foreach (Node bar in tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.ChatTitleBar, n); })) {
        panelSeen = true;
        string title = null;
        string callName = "";
        bool callSeen = false;
        foreach (Node child in bar.Children) {
          if (title == null && child.ClassName == profile.ChatTitleButtonClass) {
            string name = TitleBarName(LiveName(child));
            if (name.Length > 0) title = name;
          } else if (!callSeen && child.ClassName == profile.ChatKindClass) {
            callName = LiveName(child);
            callSeen = true;
          }
        }
        // 標題讀不到（Title 為 null）也列出：呼叫者要能區分「沒有聊天室」和「聊天室標題未知」。
        var t = new OpenTitle();
        t.Tree = tree;
        t.Window = tree.Kind;
        t.Title = title;
        t.Kind = ChatKindOf(callName, profile);
        titles.Add(t);
      }
    }
    return titles;
  }

  static Dictionary<string, object> CurrentTitle(Profile profile, Scene scene, string version) {
    bool panelSeen;
    List<OpenTitle> titles = ReadTitles(profile, scene, out panelSeen);
    if (titles.Count == 0) throw new UiaFailure("uia_chat_not_open");
    // 任一個已開聊天室的標題讀不到就不回傳部分結果。
    if (titles.Exists(delegate (OpenTitle t) { return t.Title == null; })) throw new UiaFailure("uia_title_not_found");
    var chats = new List<object>();
    foreach (OpenTitle t in titles) {
      var c = new Dictionary<string, object>();
      c["window"] = t.Window;
      c["title"] = t.Title;
      c["chatKind"] = t.Kind;
      chats.Add(c);
    }
    Dictionary<string, object> r = Ok();
    r["version"] = version;
    r["chats"] = chats;
    return r;
  }

  // T5.2 read_messages：標題相符的已開聊天室（用 DecideOpened 的同一套規則：剛好一個相符、所有已開聊天室標題都讀得到、
  // group_suffix 要 chatKind 是 group）在它所在的視窗裡找訊息清單，回傳最後 count 項的 Name（舊到新）。
  // 一個視窗只有一個 ChatMessagePanel，所以訊息清單要剛好一個，否則不知道是哪個聊天室的。只讀 Name，不 Invoke、不捲動。
  static Dictionary<string, object> ReadMessages(Profile profile, Scene scene, string title, int count, string version, ChatTypeKind kind) {
    bool panelSeen;
    List<OpenTitle> opened = ReadTitles(profile, scene, out panelSeen);
    if (opened.Count == 0) throw new UiaFailure("uia_chat_not_open");
    bool noCallButton = kind != null && kind.TitleNoCallButton;
    var kinds = new List<string>();
    foreach (OpenTitle t in opened) kinds.Add(noCallButton && t.Kind == "unknown" ? "group" : t.Kind);
    int chosen = DecideOpened(TitleMatches(opened, title, profile), kinds);
    if (chosen < 0) throw new UiaFailure("uia_message_chat_not_found");
    WindowTree tree = opened[chosen].Tree;
    int titleBars = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.ChatTitleBar, n); }).Count;
    List<Node> lists = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.MessageList, n); });
    if (titleBars != 1 || lists.Count != 1) throw new UiaFailure("uia_message_list_not_found").With("matched", lists.Count);
    var items = new List<Node>();
    foreach (Node child in lists[0].Children) if (Matches(profile.MessageItem, child)) items.Add(child);
    var names = new List<string>();
    for (int i = Math.Max(0, items.Count - count); i < items.Count; i++) names.Add(LiveName(items[i]));
    Dictionary<string, object> r = Ok();
    r["version"] = version;
    r["window"] = opened[chosen].Window;
    r["itemCount"] = items.Count;
    r["names"] = names;
    return r;
  }
}
