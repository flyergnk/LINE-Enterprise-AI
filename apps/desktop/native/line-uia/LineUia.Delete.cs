// F3〈刪除訊息〉：社群訊息從所有成員端刪除（delete_message）；LineUia 的 partial class。LineBridge 新寫。
// 實測依據：docs/reference/uia-group-actions.md §3.1（右鍵選單）、§3.3（刪除流程）、§3.3.2（聊天室搜尋）。
// 不切前景：右鍵與聊天室搜尋用 PostMessage（點擊、WM_CHAR、Enter），選單、對話框、確認框用 UIA Invoke。不捲動。訊息 Name 只用來比對，不回傳。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Automation;

internal static partial class LineUia {
  // 白名單 messageDelete：介面固定文字（各語言，符合任一個即可）與視窗 ClassName。
  internal sealed class DeleteSpec {
    public string MenuClass;           // 訊息右鍵選單（頂層）
    public string MenuItemClass;
    public HashSet<string> DeleteName;
    public HashSet<string> UnsendName;
    public HashSet<string> ReportName;
    public string DialogClass;         // 刪除範圍對話框（頂層）
    public string ButtonClass;
    public HashSet<string> AllMembersName;
    public string AlertTextClass;
    public HashSet<string> AlertTextContains;
    public HashSet<string> ConfirmName;
    // 聊天室搜尋（標題列「搜尋聊天」；只認聊天室面板底下的元素，主視窗左上的聊天清單搜尋不碰）。
    public string SearchPanelClass;
    public HashSet<string> SearchButtonName;
    public string SearchBoxClass;
    public HashSet<string> SearchCloseName;
    public HashSet<string> SearchNextName;
    public string SearchCounterClass;
    public System.Text.RegularExpressions.Regex SearchCounter;   // 「第幾筆/共幾筆」
  }

  const int MaxDeleteNames = 4;
  const int MaxDeleteQueryChars = 200;
  const int MaxSearchHits = 20;
  const int SearchClickWaitMs = 800, SearchClickTries = 3, SearchCounterWaitMs = 4000, SearchStepWaitMs = 2000;
  const int VisibleMarginPx = 10;
  // 右鍵的水平位置，依序試。自己的泡泡右緣離項目右緣約 58 px；別人的泡泡左緣離項目左緣約 56 px，
  // 單字泡泡（「好」）右緣約在 100 px，110 px 點不到（開發電腦實測）。
  static readonly int[] OwnClickInsetsX = { 75 }, OtherClickInsetsX = { 70, 110 };
  const int DeleteDialogWaitMs = 2000, DeletePollMs = 50;
  const int ChatLostWaitMs = 3000, ChatLostPollMs = 200;

  // 純函式：訊息項目 Name 去掉結尾的已讀欄（「, 已讀」「, 已讀 3」）。沒有已讀欄時原樣回傳。
  internal static string StripReadLabel(string name, NameFormat f) {
    int cut = name.LastIndexOf(f.Separator, StringComparison.Ordinal);
    if (cut < 0) return name;
    return f.ReadLabel.IsMatch(name.Substring(cut + f.Separator.Length)) ? name.Substring(0, cut) : name;
  }

  // 純函式：清單項目中（去掉已讀欄後）Name 在 names 裡的項目。回傳符合的 index；沒有回 -1，超過一個回 -2。
  internal static int DecideDeleteMatch(IList<string> itemNames, ICollection<string> names, NameFormat f) {
    int found = -1;
    for (int i = 0; i < itemNames.Count; i++) {
      if (!names.Contains(StripReadLabel(itemNames[i], f))) continue;
      if (found >= 0) return -2;
      found = i;
    }
    return found;
  }

  // 純函式：上下相鄰訊息比對。從 index 往上（往下）找第一個像訊息的項目（Name 含分隔字串；日期列、系統提示沒有），
  // 去掉已讀欄後要在 prevNames（nextNames）裡。prevNames、nextNames 是 null 表示 DB 那一側沒有可比對的訊息，不比對。
  // 往上找不到（更舊的還沒載入）不算不符；往下找不到算不符（DB 有更新的訊息，畫面一定有）。
  internal static bool DecideDeleteNeighbors(IList<string> itemNames, int index, ICollection<string> prevNames, ICollection<string> nextNames,
      NameFormat f) {
    if (prevNames != null) {
      int i = index - 1;
      while (i >= 0 && itemNames[i].IndexOf(f.Separator, StringComparison.Ordinal) < 0) i--;
      if (i >= 0 && !prevNames.Contains(StripReadLabel(itemNames[i], f))) return false;
    }
    if (nextNames != null) {
      int i = index + 1;
      while (i < itemNames.Count && itemNames[i].IndexOf(f.Separator, StringComparison.Ordinal) < 0) i++;
      if (i >= itemNames.Count || !nextNames.Contains(StripReadLabel(itemNames[i], f))) return false;
    }
    return true;
  }

  // 純函式：選單項目 Name → 是否符合自己或別人的訊息，以及「刪除」是否剛好一個。
  internal static bool DecideDeleteMenu(IList<string> items, bool own, DeleteSpec spec) {
    int delete = 0;
    bool unsend = false, report = false;
    foreach (string name in items) {
      if (spec.DeleteName.Contains(name)) delete++;
      if (spec.UnsendName.Contains(name)) unsend = true;
      if (spec.ReportName.Contains(name)) report = true;
    }
    return delete == 1 && (own ? unsend && !report : report && !unsend);
  }

  // 純函式：是不是訊息的右鍵選單（有刪除、收回或檢舉任一項）；聊天室背景選單（全選、背景設定）不是。
  internal static bool IsMessageMenu(IList<string> items, DeleteSpec spec) {
    foreach (string name in items) {
      if (spec.DeleteName.Contains(name) || spec.UnsendName.Contains(name) || spec.ReportName.Contains(name)) return true;
    }
    return false;
  }

  // 右鍵的高度（螢幕座標），依序試：上緣往下 12、30 px（自己的單行泡泡只佔項目最上面約 22 px，開發電腦實測），
  // 再來中線、下緣往上 20 px。超出項目的高度不用。
  static double[] DeleteClickHeights(System.Windows.Rect r) {
    var ys = new List<double>();
    foreach (double y in new double[] { r.Y + 12, r.Y + 30, r.Y + r.Height / 2, r.Bottom - 20 }) {
      if (y > r.Y && y < r.Bottom && !ys.Exists(delegate (double v) { return Math.Abs(v - y) < 6; })) ys.Add(y);
    }
    return ys.ToArray();
  }

  static List<string> RequireDeleteNames(Dictionary<string, object> request) {
    object v;
    object[] items = request.TryGetValue("names", out v) ? v as object[] : null;
    if (items == null || items.Length == 0 || items.Length > MaxDeleteNames) throw new UiaFailure("uia_argument_invalid").With("argument", "names");
    var names = new List<string>();
    foreach (object item in items) {
      string s = item as string;
      if (String.IsNullOrEmpty(s) || s.Length > MaxTextChars + MaxNameChars) throw new UiaFailure("uia_argument_invalid").With("argument", "names");
      names.Add(s);
    }
    return names;
  }

  static List<string> RequireStringList(Dictionary<string, object> request, string key, int maxCount) {
    object v;
    object[] items = request.TryGetValue(key, out v) ? v as object[] : null;
    if (items == null || items.Length > maxCount) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    var list = new List<string>();
    foreach (object item in items) {
      string s = item as string;
      if (s == null || s.Length > MaxRequestChars) throw new UiaFailure("uia_argument_invalid").With("argument", key);
      list.Add(s);
    }
    return list;
  }

  // 可省略的相鄰訊息 Name：沒有這個鍵回 null（不比對）；有就要是 1 個以上的字串。
  static HashSet<string> OptionalNeighborNames(Dictionary<string, object> request, string key) {
    if (!request.ContainsKey(key)) return null;
    object[] items = request[key] as object[];
    if (items == null || items.Length == 0 || items.Length > MaxDeleteNames) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    var names = new HashSet<string>(StringComparer.Ordinal);
    foreach (object item in items) {
      string s = item as string;
      if (String.IsNullOrEmpty(s) || s.Length > MaxTextChars + MaxNameChars) throw new UiaFailure("uia_argument_invalid").With("argument", key);
      names.Add(s);
    }
    return names;
  }

  // --pure：decide_delete_match {version, items, names}、decide_delete_menu {version, items, own}、
  // decide_delete_neighbors {version, items, index, prevNames?, nextNames?}。
  static Dictionary<string, object> RunDeletePure(string command, Dictionary<string, object> request, Profile p) {
    Dictionary<string, object> r = Ok();
    if (command == "decide_delete_neighbors") {
      List<string> items = RequireStringList(request, "items", MaxMessageCount);
      int index = RequireInt(request, "index", 0, Math.Max(0, items.Count - 1));
      r["neighborsOk"] = DecideDeleteNeighbors(items, index, OptionalNeighborNames(request, "prevNames"), OptionalNeighborNames(request, "nextNames"), p.Format);
      return r;
    }
    if (command == "decide_delete_match") {
      List<string> items = RequireStringList(request, "items", MaxMessageCount);
      var names = new HashSet<string>(RequireDeleteNames(request), StringComparer.Ordinal);
      int chosen = DecideDeleteMatch(items, names, p.Format);
      r["index"] = chosen >= 0 ? (object)chosen : null;
      r["ambiguous"] = chosen == -2;
      return r;
    }
    if (p.MessageDelete == null) throw new UiaFailure("uia_delete_unsupported");
    r["menuOk"] =DecideDeleteMenu(RequireStringList(request, "items", 64), RequireBool(request, "own"), p.MessageDelete);
    return r;
  }

  sealed class DeleteTarget {
    public InputTarget Chat;
    public IntPtr Window;
    public Node List;
    public Node Item;
  }

  // 目標訊息的預期 Name 與上下相鄰訊息的預期 Name（null 表示那一側不比對）。
  sealed class DeleteNames {
    public HashSet<string> Target, Prev, Next;
  }

  // 訊息定位：已開聊天室（T5.3 定位）訊息清單中符合的項目，上下相鄰訊息也要對上。沒有回 Item = null；
  // 超過一個丟 ambiguous；相鄰訊息對不上丟 uia_delete_neighbor_mismatch。
  // chat：已定位的聊天室（只刪社群訊息，呼叫者已拒絕其他 chatType）。
  static DeleteTarget LocateDeleteTarget(Profile profile, InputTarget chat, LineProcess line, DeleteNames expected) {
    HashSet<string> names = expected.Target;
    List<Node> lists = chat.Chat.Tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.MessageList, n); });
    if (lists.Count != 1) throw new UiaFailure("uia_message_list_not_found").With("matched", lists.Count);
    var items = new List<Node>();
    foreach (Node child in lists[0].Children) if (Matches(profile.MessageItem, child)) items.Add(child);
    var itemNames = new List<string>();
    foreach (Node n in items) itemNames.Add(LiveName(n));
    int chosen = DecideDeleteMatch(itemNames, names, profile.Format);
    if (chosen == -2) throw new UiaFailure("uia_delete_message_ambiguous");
    if (chosen >= 0 && !DecideDeleteNeighbors(itemNames, chosen, expected.Prev, expected.Next, profile.Format)) {
      throw new UiaFailure("uia_delete_neighbor_mismatch");
    }
    var t = new DeleteTarget();
    t.Chat = chat;
    t.Window = TopWindowHandle(chat, line);
    t.List = lists[0];
    t.Item = chosen >= 0 ? items[chosen] : null;
    return t;
  }

  static System.Windows.Rect RectOf(Node n) {
    try { return n.Element.Current.BoundingRectangle; } catch (Exception) { return System.Windows.Rect.Empty; }
  }

  static bool UsableRect(System.Windows.Rect r) {
    return !r.IsEmpty && !Double.IsInfinity(r.X) && !Double.IsInfinity(r.Y) && r.Width > 0 && r.Height > 0;
  }

  // 目標整則在訊息清單可見範圍內（上下各留 VisibleMarginPx）。
  static bool FullyVisible(DeleteTarget t) {
    if (t.Item == null) return false;
    System.Windows.Rect list = RectOf(t.List), r = RectOf(t.Item);
    return UsableRect(list) && UsableRect(r) && r.Top >= list.Top + VisibleMarginPx && r.Bottom <= list.Bottom - VisibleMarginPx;
  }

  // 1～2 訊息定位：畫面上有（整則可見）就直接用；沒有時用聊天室搜尋 query 跳過去（不捲動）。
  static DeleteTarget FindDeleteTarget(Profile profile, LineProcess line, string title, DeleteNames names, string query, int pollMs) {
    DeleteTarget t = LocateDeleteTarget(profile, LocateInput(profile, Observe(line, profile), title, true), line, names);
    if (FullyVisible(t)) return t;
    if (query == null) throw new UiaFailure(t.Item == null ? "uia_delete_message_not_found" : "uia_delete_not_visible");
    return SearchToTarget(profile, line, title, names, query, pollMs);
  }

  // 聊天室面板底下（ClassName 鏈含 SearchPanelClass）的元素；主視窗左上的聊天清單搜尋不在面板裡。
  static List<Node> PanelNodes(WindowTree tree, DeleteSpec spec, string cls, HashSet<string> names) {
    string panel = "/" + spec.SearchPanelClass + "/";
    return tree.Nodes.FindAll(delegate (Node n) {
      return n.ClassName == cls && ("/" + n.Chain + "/").Contains(panel) && (names == null || names.Contains(LiveName(n)));
    });
  }

  static WindowTree ChatTree(Profile profile, LineProcess line, string title) {
    return RelocateChat(profile, line, title).Chat.Tree;
  }

  // 搜尋途中重新定位：LINE 跳到搜尋結果重繪時，標題列可能一瞬間讀不到；ChatLostWaitMs 內重讀。
  // 等不到回 uia_delete_chat_lost（聊天室已不在畫面上，或標題一直讀不到）。每次都重新比對標題，不會在別的聊天室動作。
  static InputTarget RelocateChat(Profile profile, LineProcess line, string title) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      try {
        return LocateInput(profile, Observe(line, profile), title, true);
      } catch (UiaFailure f) {
        if (f.Code != "uia_state_chat_not_found") throw;
        if (watch.ElapsedMilliseconds >= ChatLostWaitMs) throw new UiaFailure("uia_delete_chat_lost");
      } catch (ElementNotAvailableException) {
        if (watch.ElapsedMilliseconds >= ChatLostWaitMs) throw new UiaFailure("uia_delete_chat_lost");
      }
      Thread.Sleep(ChatLostPollMs);
    }
  }

  // 「第幾筆/共幾筆」：面板裡剛好一個符合格式的文字才算；沒有回 null。
  static int[] SearchCounterOf(WindowTree tree, DeleteSpec spec) {
    int[] found = null;
    foreach (Node n in PanelNodes(tree, spec, spec.SearchCounterClass, null)) {
      System.Text.RegularExpressions.Match m = spec.SearchCounter.Match(LiveName(n));
      if (!m.Success) continue;
      if (found != null) return null;
      found = new int[] { Int32.Parse(m.Groups[1].Value), Int32.Parse(m.Groups[2].Value) };
    }
    return found;
  }

  // 背景點按鈕：先送 WM_MOUSEMOVE 讓 Qt 按鈕進入 hover，再按下放開；沒有 hover 時按鈕不接受點擊（開發電腦實測：
  // 「搜尋聊天」「關閉搜尋欄位」只送按下放開時沒有作用）。
  static bool ClickNode(IntPtr window, Node n) {
    System.Windows.Rect r = RectOf(n);
    if (!UsableRect(r)) return false;
    double x = r.X + r.Width / 2, y = r.Y + r.Height / 2;
    POINT p;
    if (!ToClient(window, x, y, out p)) return false;
    PostMessageW(window, WmMouseMove, IntPtr.Zero, (IntPtr)((p.Y << 16) | (p.X & 0xFFFF)));
    Thread.Sleep(BackgroundClickMs);
    return PostClickAt(window, x, y);
  }

  // 背景點面板按鈕，直到 done 成立：Qt 按鈕的背景點擊時有時沒反應（開發電腦實測，同一顆按鈕第二次才生效），
  // 每次點完等 SearchClickWaitMs，畫面沒變才重新找按鈕再點，最多 SearchClickTries 次。
  static bool ClickPanelButtonUntil(Profile profile, LineProcess line, string title, DeleteSpec spec, IntPtr window,
      HashSet<string> buttonName, Predicate<WindowTree> done, int pollMs) {
    for (int attempt = 0; attempt < SearchClickTries; attempt++) {
      List<Node> buttons = PanelNodes(ChatTree(profile, line, title), spec, spec.ButtonClass, buttonName);
      if (buttons.Count != 1 || !ClickNode(window, buttons[0])) return false;
      Stopwatch watch = Stopwatch.StartNew();
      while (watch.ElapsedMilliseconds < SearchClickWaitMs) {
        Thread.Sleep(pollMs);
        if (done(ChatTree(profile, line, title))) return true;
      }
    }
    return false;
  }

  // 聊天室搜尋：背景點標題列「搜尋聊天」→ 背景點面板裡的搜尋框、WM_CHAR 打 query → Enter → 讀「i/N」；
  // 每一筆都重新定位，目標整則可見就停，否則背景點「下一筆」，最多 MaxSearchHits 筆。搜尋列不關（切換聊天室時 LINE 自己收掉）。
  static DeleteTarget SearchToTarget(Profile profile, LineProcess line, string title, DeleteNames names, string query, int pollMs) {
    DeleteSpec spec = profile.MessageDelete;
    InputTarget chat = RelocateChat(profile, line, title);
    IntPtr window = TopWindowHandle(chat, line);
    WindowTree tree = chat.Chat.Tree;
    // 搜尋列已經開著（上一次刪除留下的、或使用者開的）：先關掉再開，搜尋框才會是空的。
    if (PanelNodes(tree, spec, spec.SearchBoxClass, null).Count > 0 && !CloseChatSearch(profile, line, title, spec, window, pollMs)) {
      throw new UiaFailure("uia_delete_search_busy");
    }
    bool opened = ClickPanelButtonUntil(profile, line, title, spec, window, spec.SearchButtonName,
      delegate (WindowTree t) { return PanelNodes(t, spec, spec.SearchBoxClass, null).Count == 1; }, pollMs);
    {
      if (!opened) throw new UiaFailure("uia_delete_search_failed").With("step", "button");
      List<Node> boxes = PanelNodes(ChatTree(profile, line, title), spec, spec.SearchBoxClass, null);
      if (boxes.Count != 1 || !ClickNode(window, boxes[0])) throw new UiaFailure("uia_delete_search_failed").With("step", "box");
      TypeBackground(window, query);
      PostMessageW(window, WmKeyDown, (IntPtr)VkReturn, (IntPtr)1);
      PostMessageW(window, WmKeyUp, (IntPtr)VkReturn, unchecked((IntPtr)(int)0xC0000001));
      int[] counter = WaitSearchCounter(profile, line, title, spec, null, SearchCounterWaitMs, pollMs);
      if (counter == null) throw new UiaFailure("uia_delete_message_not_found").With("cause", "search_no_result");
      for (int hit = 0; hit < MaxSearchHits; hit++) {
        DeleteTarget t = LocateDeleteTarget(profile, RelocateChat(profile, line, title), line, names);
        if (FullyVisible(t)) return t;
        if (counter[0] >= counter[1]) break;
        List<Node> next = PanelNodes(ChatTree(profile, line, title), spec, spec.ButtonClass, spec.SearchNextName);
        if (next.Count != 1 || !ClickNode(window, next[0])) break;
        counter = WaitSearchCounter(profile, line, title, spec, counter, SearchStepWaitMs, pollMs);
        if (counter == null) break;
      }
      throw new UiaFailure("uia_delete_message_not_found").With("cause", "search_hits_not_visible");
    }
  }

  // 等計數出現（before 是 null）或和 before 不同。
  static int[] WaitSearchCounter(Profile profile, LineProcess line, string title, DeleteSpec spec, int[] before, int waitMs, int pollMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      int[] now = SearchCounterOf(ChatTree(profile, line, title), spec);
      if (now != null && (before == null || now[0] != before[0])) return now;
      if (watch.ElapsedMilliseconds >= waitMs) return null;
      Thread.Sleep(pollMs);
    }
  }

  // 背景點面板裡的「關閉搜尋欄位」，等搜尋框消失；關掉了回 true。
  static bool CloseChatSearch(Profile profile, LineProcess line, string title, DeleteSpec spec, IntPtr window, int pollMs) {
    try {
      return ClickPanelButtonUntil(profile, line, title, spec, window, spec.SearchCloseName,
        delegate (WindowTree t) { return PanelNodes(t, spec, spec.SearchBoxClass, null).Count == 0; }, pollMs);
    } catch (UiaFailure) {
      return false;
    } catch (ElementNotAvailableException) {
      return false;
    }
  }

  static List<IntPtr> LineTopWindowsOfClass(LineProcess line, string cls) {
    var found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr w, IntPtr param) {
      if (!IsWindowVisible(w)) return true;
      uint pid;
      if (GetWindowThreadProcessId(w, out pid) == 0 || !line.ProcessIds.Contains((int)pid)) return true;
      try {
        if (String.Equals(AutomationElement.FromHandle(w).Current.ClassName, cls, StringComparison.Ordinal)) found.Add(w);
      } catch (Exception) {
        // 視窗剛關掉。
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static IntPtr WaitNewTopWindow(LineProcess line, string cls, HashSet<IntPtr> before, int waitMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (watch.ElapsedMilliseconds < waitMs) {
      foreach (IntPtr w in LineTopWindowsOfClass(line, cls)) if (!before.Contains(w)) return w;
      Thread.Sleep(DeletePollMs);
    }
    return IntPtr.Zero;
  }

  static List<AutomationElement> NamedDescendants(AutomationElement root, string cls, HashSet<string> names) {
    var found = new List<AutomationElement>();
    try {
      foreach (AutomationElement e in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, cls))) {
        if (names.Contains(SafeName(e))) found.Add(e);
      }
    } catch (Exception) {
      // 視窗剛關掉。
    }
    return found;
  }

  static bool TryInvoke(AutomationElement e) {
    try {
      object pattern;
      if (!e.Current.IsEnabled || !e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
      ((InvokePattern)pattern).Invoke();
      return true;
    } catch (Exception) {
      return false;
    }
  }

  static void CloseByPattern(AutomationElement e) {
    try {
      object pattern;
      if (e.TryGetCurrentPattern(WindowPattern.Pattern, out pattern)) ((WindowPattern)pattern).Close();
    } catch (Exception) {
      // 已經關了。
    }
  }

  // 主視窗與個別視窗底下、文字含 AlertTextContains 的確認框。
  static AutomationElement FindDeleteAlert(Profile profile, LineProcess line, DeleteSpec spec) {
    Scene scene = Observe(line, profile);
    foreach (Node alert in Alerts(profile, scene)) {
      try {
        foreach (AutomationElement text in alert.Element.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ClassNameProperty, spec.AlertTextClass))) {
          string name = SafeName(text);
          foreach (string part in spec.AlertTextContains) if (name.Contains(part)) return alert.Element;
        }
      } catch (Exception) {
        // 視窗剛關掉。
      }
    }
    return null;
  }

  static Dictionary<string, object> DeleteMessage(Profile profile, LineProcess line, string title, DeleteNames names, bool own, string query, int pollMs) {
    DeleteSpec spec = profile.MessageDelete;
    if (spec == null) throw new UiaFailure("uia_delete_unsupported");
    // 1～2 訊息定位（畫面上沒有時聊天室搜尋）。右鍵前重新定位一次，要還是整則可見。
    FindDeleteTarget(profile, line, title, names, query, pollMs);
    DeleteTarget t = LocateDeleteTarget(profile, RelocateChat(profile, line, title), line, names);
    if (!FullyVisible(t)) throw new UiaFailure(t.Item == null ? "uia_delete_message_not_found" : "uia_delete_not_visible");
    // 3 右鍵：點擊前一刻重讀 rect。項目比泡泡高（自己的單行訊息上方有空白），依序試項目內的幾個高度；
    // 點到空白會開出聊天室背景選單（沒有刪除、收回、檢舉），關掉後換下一個高度。點擊都在目標項目的 rect 內。
    System.Windows.Rect r = RectOf(t.Item);
    if (!UsableRect(r)) throw new UiaFailure("uia_delete_not_visible");
    var points = new List<System.Windows.Point>();
    foreach (int inset in own ? OwnClickInsetsX : OtherClickInsetsX) {
      foreach (double y in DeleteClickHeights(r)) points.Add(new System.Windows.Point(own ? r.Right - inset : r.Left + inset, y));
    }
    HashSet<IntPtr> dialogsBefore = new HashSet<IntPtr>(LineTopWindowsOfClass(line, spec.DialogClass));
    IntPtr menu = IntPtr.Zero;
    AutomationElement deleteItem = null;
    var itemNames = new List<string>();
    for (int attempt = 0; attempt < points.Count; attempt++) {
      POINT p;
      if (!ToClient(t.Window, points[attempt].X, points[attempt].Y, out p)) throw new UiaFailure("uia_delete_click_failed");
      HashSet<IntPtr> menusBefore = new HashSet<IntPtr>(LineTopWindowsOfClass(line, spec.MenuClass));
      IntPtr lParam = (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
      PostMessageW(t.Window, WmMouseMove, IntPtr.Zero, lParam);
      if (!PostMessageW(t.Window, WmRButtonDown, (IntPtr)MkRButton, lParam)) throw new UiaFailure("uia_delete_click_failed");
      Thread.Sleep(BackgroundClickMs);
      PostMessageW(t.Window, WmRButtonUp, IntPtr.Zero, lParam);
      menu = WaitNewTopWindow(line, spec.MenuClass, menusBefore, MenuWaitMs);
      if (menu == IntPtr.Zero) throw new UiaFailure("uia_delete_menu_not_shown");
      // 4 選單判斷 → Invoke「刪除」。
      deleteItem = null;
      itemNames = new List<string>();
      try {
        AutomationElement root = AutomationElement.FromHandle(menu);
        foreach (AutomationElement item in root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ClassNameProperty, spec.MenuItemClass))) {
          string name = SafeName(item);
          itemNames.Add(name);
          if (spec.DeleteName.Contains(name)) deleteItem = item;
        }
      } catch (Exception) {
        deleteItem = null;
      }
      if (IsMessageMenu(itemNames, spec) || attempt == points.Count - 1) break;
      CloseMenu(menu);
      Thread.Sleep(BackgroundClickMs);
    }
    if (!DecideDeleteMenu(itemNames, own, spec)) deleteItem = null;
    if (deleteItem == null || !TryInvoke(deleteItem)) {
      CloseMenu(menu);
      // 選單項目是 LINE 介面固定文字（不含訊息內容），回給呼叫者方便對照白名單。
      throw new UiaFailure("uia_delete_menu_mismatch").With("menuItems", itemNames.ToArray());
    }
    // 5 刪除範圍對話框 → Invoke「全員的訊息記錄」。
    IntPtr dialog = WaitNewTopWindow(line, spec.DialogClass, dialogsBefore, DeleteDialogWaitMs);
    if (dialog == IntPtr.Zero) {
      CloseMenu(menu);
      throw new UiaFailure("uia_delete_dialog_mismatch");
    }
    AutomationElement dialogRoot = AutomationElement.FromHandle(dialog);
    List<AutomationElement> all = NamedDescendants(dialogRoot, spec.ButtonClass, spec.AllMembersName);
    if (all.Count != 1 || !TryInvoke(all[0])) {
      CloseByPattern(dialogRoot);
      throw new UiaFailure("uia_delete_dialog_mismatch");
    }
    // 6 確認框（主視窗的 owned AlertWindow）→ Invoke「確定」。之後的失敗結果不明。
    AutomationElement alertRoot = null;
    Stopwatch watch = Stopwatch.StartNew();
    while (alertRoot == null && watch.ElapsedMilliseconds < DeleteDialogWaitMs) {
      alertRoot = FindDeleteAlert(profile, line, spec);
      if (alertRoot == null) Thread.Sleep(DeletePollMs);
    }
    if (alertRoot == null) throw new UiaFailure("uia_delete_confirm_mismatch");
    List<AutomationElement> confirm = NamedDescendants(alertRoot, spec.ButtonClass, spec.ConfirmName);
    if (confirm.Count != 1) {
      CloseByPattern(alertRoot);
      throw new UiaFailure("uia_delete_confirm_mismatch");
    }
    if (!TryInvoke(confirm[0])) throw new UiaFailure("uia_delete_result_unknown");
    // 一次性動作：按下確定就結束，不檢查結果、不重試。
    Dictionary<string, object> ok = Ok();
    ok["version"] = line.Version;
    ok["window"] = t.Chat.Chat.Window;
    ok["result"] = "deleted";
    return ok;
  }
}
