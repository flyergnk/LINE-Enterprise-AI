// F3 動作層指令（set_text、send_enter、paste_image、send_file）；LineUia 的 partial class。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

internal static partial class LineUia {
  // 文字輸入：再確認一次輸入框是空的（狀態檢查之後使用者可能又打字），SetValue，等 Value 等於 text。
  // 不相等（或 SetValue 失敗）時，只有輸入框的內容剛好是這次填的 text 才清空（ClearOwnText）；是別的內容（使用者在這期間打的字、
  // 或 LINE 改過的文字）就不動它（第 1 輪審查 P1-1）。這段文字不會被送出：送出動作要求 Value 完全等於 text。
  // 不打擾使用者（2026-12-09）：
  // - 背景模式（預設）：對聊天室所在的頂層 hwnd PostMessage 左鍵點輸入框中心（移動 Qt 焦點，避開搜尋框），再逐個 UTF-16 code unit
  //   送 WM_CHAR。前景不變、LINE 最小化也可以、使用者同時在別的視窗打字互不干擾（測試電腦 E1～E6 實測）。UIA 只用來讀。
  //   清字也用背景 Backspace（ClearOwnTextBackground）。
  // - 前景模式（退路）：拿不到輸入框矩形（最小化等）時才用 SetValue（會切前景，送完由 restore_foreground 還回去）。
  // idleBaseline：RunLine 只有在 LINE 已在前景時才等閒置；前景模式沒有基準時在這裡補等。有基準時 Value 等於 text 後再比一次，
  // 期間有新輸入就清掉自己的字、回 uia_user_input。回傳 mode、inputTick（沒有基準時 null）、prevForeground。
  static Dictionary<string, object> SetText(Profile profile, Scene scene, LineProcess line, string title, string text, int timeoutMs, int pollMs,
      uint? idleBaseline, IntPtr foreground, int idleMs, int idleWaitMs, List<Mention> mentions, bool backgroundOnly) {
    InputTarget t = LocateInput(profile, scene, title);
    if (InputValue(t).Length != 0) throw new UiaFailure("uia_state_draft_present");
    IntPtr window = TopWindowHandle(t, line);
    string mode = null;
    // F3〈標註〉：只走背景，沒有前景退路（SetValue 不會跳出名單）。
    if (mentions != null) {
      if (!BackgroundClick(t, window)) throw new UiaFailure("uia_mention_unavailable").With("cleared", false);
      TypeWithMentions(profile, line, title, t, window, text, mentions, timeoutMs, pollMs);
      if (idleBaseline.HasValue) AbortIfInput(t, window, MentionInputValue(text, mentions), idleBaseline.Value);
      Dictionary<string, object> m = Ok();
      m["version"] = line.Version;
      m["window"] = t.Chat.Window;
      m["mode"] = "background";
      m["inputTick"] = idleBaseline.HasValue ? (object)(long)idleBaseline.Value : null;
      AddInputCursor(m, idleBaseline.HasValue);
      m["prevForeground"] = foreground.ToInt64();
      return m;
    }
    if (BackgroundClick(t, window)) {
      mode = "background";
      // 0.1.15：0.1.14 實測一則 66 字掉了中間 6 字（PostMessage 的 WM_CHAR 沒進輸入框），殘字留在輸入框。
      // 改用 SendMessageTimeout 同步送字；仍然不相等時清掉自己的字（子序列判斷）再整段重打一次。
      for (int attempt = 0; ; attempt++) {
        TypeBackground(window, text);
        if (WaitValue(t, text, timeoutMs, pollMs)) break;
        // 0.1.42：最小化時背景點擊沒讓字進輸入框（輸入框仍是空的）→ 改走前景模式。
        if (attempt == 0 && IsIconic(window) && InputValue(t).Length == 0) { mode = null; break; }
        bool cleared = ClearOwnTextBackground(t, window, text);
        // 0.1.39：LINE 在前景、填字途中使用者打了字（0.1.38 測試電腦 A3）：回 uia_user_input，不重打。
        // 輸入框混著使用者的字時不會清（分不出哪些是自己的），cleared=false，字留給使用者處理；Value 不等於 text，不會送出。
        if (idleBaseline.HasValue && UserInputSince(idleBaseline.Value)) {
          throw new UiaFailure("uia_user_input").With("cleared", cleared).With("mode", mode);
        }
        if (!cleared || attempt >= BackgroundRetries || !BackgroundClick(t, window)) {
          throw new UiaFailure("uia_text_mismatch").With("cleared", cleared).With("mode", mode).With("attempts", attempt + 1);
        }
      }
    }
    if (mode == null) {
      if (backgroundOnly) throw new UiaFailure("uia_background_unavailable");
      mode = "foreground";
      window = IntPtr.Zero;
      if (!idleBaseline.HasValue) idleBaseline = WaitIdle(idleMs, idleWaitMs);
      try {
        t.Value.SetValue(text);
      } catch (ElementNotAvailableException) {
        throw;
      } catch (Exception) {
        throw new UiaFailure("uia_text_set_failed").With("cleared", ClearOwnText(t, text)).With("mode", mode);
      }
    }
    if (!WaitValue(t, text, timeoutMs, pollMs)) {
      bool cleared = window == IntPtr.Zero ? ClearAfterSetValue(t, text, idleBaseline) : ClearOwn(t, window, text);
      throw new UiaFailure("uia_text_mismatch").With("cleared", cleared).With("mode", mode);
    }
    if (idleBaseline.HasValue) AbortIfInput(t, window, text, idleBaseline.Value);
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["window"] = t.Chat.Window;
    r["mode"] = mode;
    r["inputTick"] = idleBaseline.HasValue ? (object)(long)idleBaseline.Value : null;
    AddInputCursor(r, idleBaseline.HasValue);
    r["prevForeground"] = foreground.ToInt64();
    return r;
  }

  static void AddInputCursor(Dictionary<string, object> r, bool hasBaseline) {
    if (!hasBaseline || !InputCursor.HasValue) return;
    r["inputCursorX"] = InputCursor.Value.X;
    r["inputCursorY"] = InputCursor.Value.Y;
  }

  // ---------------- 背景輸入（2026-12-09 測試電腦實驗 E1～E6） ----------------
  const uint WmChar = 0x0102, WmLButtonDown = 0x0201, WmLButtonUp = 0x0202;
  const int MkLButton = 0x0001, VkBack = 0x08;
  const int BackgroundCharMs = 10;     // SendMessageTimeout 已等 LINE 處理完每個字，間隔只是讓出 CPU
  const uint CharSendTimeoutMs = 1000;
  const uint SmtoAbortIfHung = 0x0002;
  const int BackgroundRetries = 1;     // 字沒對上時清掉重打的次數

  [DllImport("user32.dll", SetLastError = true)]
  static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeoutMs, out IntPtr result);

  // 逐個 UTF-16 code unit 同步送 WM_CHAR（emoji 是兩個）。逾時（LINE 沒回應）就停，交給 Value 比對判斷失敗。
  static void TypeBackground(IntPtr window, string text) {
    foreach (char ch in text) {
      IntPtr result;
      if (SendMessageTimeoutW(window, WmChar, (IntPtr)ch, (IntPtr)1, SmtoAbortIfHung, CharSendTimeoutMs, out result) == IntPtr.Zero) return;
      Thread.Sleep(BackgroundCharMs);
    }
  }

  static bool WaitValue(InputTarget t, string text, int timeoutMs, int pollMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (!String.Equals(InputValue(t), text, StringComparison.Ordinal)) {
      if (watch.ElapsedMilliseconds >= timeoutMs) return false;
      Thread.Sleep(pollMs);
    }
    return true;
  }

  // 純函式：value 的每個字都依序出現在 text 裡（text 的子序列）。打字前輸入框是空的，掉字之後的內容一定是 text 的子序列；
  // 使用者多打了字就不是，不能當成自己的字清掉。
  internal static bool IsSubsequence(string value, string text) {
    int j = 0;
    for (int i = 0; i < text.Length && j < value.Length; i++) if (text[i] == value[j]) j++;
    return j == value.Length;
  }
  const int BackgroundClickMs = 60;    // 按下到放開
  const int BackgroundSettleMs = 120;  // 點擊後等 Qt 移動焦點
  const int BackspaceWaitMs = 300;

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref POINT point);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  // 對 window PostMessage 左鍵點輸入框中心。輸入框矩形拿不到（最小化、不在畫面上）或換算後不在視窗內時回 false（不點）。
  static bool BackgroundClick(InputTarget t, IntPtr window) {
    System.Windows.Rect r;
    try {
      // 0.1.42：最小化時也點（ToClient 用還原後的位置換算；research-chatlist-search.md B5 搜尋框實測可行）。
      r = t.Input.Element.Current.BoundingRectangle;
    } catch (Exception) {
      return false;
    }
    if (r.IsEmpty || r.Width < 40 || r.Height < 12 || Double.IsInfinity(r.X) || Double.IsInfinity(r.Y)) return false;
    // 0.1.15：點右下角，不點正中央。輸入框已有多行文字時（send_enter），點中央會把游標放到文字中間，
    // 0.1.15 對聊實測 Enter 後輸入框剩下前半段加一個換行、沒有送出。點在最後一行右側之後，Qt 把游標放在文字結尾；
    // 離右邊 BackgroundClickInsetX 避開捲軸。點完再送 End，確保游標在行尾。
    if (!PostClickAt(window, r.Right - BackgroundClickInsetX, r.Bottom - BackgroundClickInsetY)) return false;
    PostMessageW(window, WmKeyDown, (IntPtr)VkEnd, (IntPtr)EndDownLParam);
    PostMessageW(window, WmKeyUp, (IntPtr)VkEnd, unchecked((IntPtr)EndUpLParam));
    Thread.Sleep(BackgroundSettleMs);
    return true;
  }

  [StructLayout(LayoutKind.Sequential)] struct WindowPlacement {
    public int Length, Flags, ShowCmd;
    public POINT MinPosition, MaxPosition;
    public WindowRect NormalPosition;
  }
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr window, ref WindowPlacement placement);

  // 螢幕座標 → client 座標。0.1.40：最小化時 UIA 矩形仍是還原後的位置，ScreenToClient 會用 -32000 換算（research-chatlist-search.md B5），
  // 改用還原後的視窗位置（rcNormalPosition；LINE 主視窗沒有非 client 區：client 原點等於視窗位置）。座標落在視窗外 → false。
  static bool ToClient(IntPtr window, double x, double y, out POINT p) {
    p = new POINT { X = (int)x, Y = (int)y };
    if (IsIconic(window)) {
      var placement = new WindowPlacement { Length = Marshal.SizeOf(typeof(WindowPlacement)) };
      if (!GetWindowPlacement(window, ref placement)) return false;
      WindowRect n = placement.NormalPosition;
      p.X -= n.Left; p.Y -= n.Top;
      return p.X >= 0 && p.Y >= 0 && p.X < n.Right - n.Left && p.Y < n.Bottom - n.Top;
    }
    return ScreenToClient(window, ref p) && p.X >= 0 && p.Y >= 0 && p.X <= 0x7FFF && p.Y <= 0x7FFF;
  }

  // 螢幕座標 (x, y) 轉成 window 的 client 座標，PostMessage 左鍵按下、放開（不碰焦點和前景）。座標落在 client 外 → false。
  static bool PostClickAt(IntPtr window, double x, double y) {
    POINT p;
    if (!ToClient(window, x, y, out p)) return false;
    IntPtr lParam = (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
    if (!PostMessageW(window, WmLButtonDown, (IntPtr)MkLButton, lParam)) return false;
    Thread.Sleep(BackgroundClickMs);
    PostMessageW(window, WmLButtonUp, IntPtr.Zero, lParam);
    Thread.Sleep(BackgroundSettleMs);
    return true;
  }

  const int BackgroundClickInsetX = 24, BackgroundClickInsetY = 6;
  const int VkEnd = 0x23;
  const int EndDownLParam = 0x014F0001;                    // extended key、scan code 0x4F
  const int EndUpLParam = unchecked((int)0xC14F0001);

  // 背景清掉自己填的字（Backspace 是否生效要測試電腦確認；不生效時回 cleared=false，字留在輸入框、不送出）：輸入框內容要是 text 的前綴，才送一個 Backspace，等內容變短，重複到清空。
  // 內容不是 text 的前綴（使用者打了字）就停手，不動別人的字。window 是 Zero（前景模式）時改用 ClearOwnText（SetValue）。
  // 0.1.18：LINE 輸入框把 SetValue 的文字當 Qt rich text 解析（測試電腦實測：<b>x</b>→x、&amp;→&、a < b > c→a c），
  // Value 不會等於 text，ClearOwnText 的「完全相等」清不掉，殘字留在輸入框。寫入前輸入框是空的（draft 檢查），
  // 寫入後使用者沒有任何輸入（GetLastInputInfo 等於基準），輸入框的內容只可能是 SetValue 寫進去的，用 SetValue("") 清掉。
  static bool ClearAfterSetValue(InputTarget t, string text, uint? baseline) {
    if (ClearOwnText(t, text)) return true;
    if (!baseline.HasValue || DecideInputGate(unchecked((uint)Environment.TickCount), LastInputTick(), baseline, 0) == "abort") return false;
    try {
      t.Value.SetValue("");
      return InputValue(t).Length == 0;
    } catch (Exception) {
      return false;
    }
  }

  static bool ClearOwn(InputTarget t, IntPtr window, string text) {
    return window == IntPtr.Zero ? ClearOwnText(t, text) : ClearOwnTextBackground(t, window, text);
  }

  static bool ClearOwnTextBackground(InputTarget t, IntPtr window, string text) {
    try {
      // 字可能只進了一部分或中間掉字：內容是 text 的子序列就算自己的（0.1.15；原本要求前綴，掉中間的字就清不掉）。
      // 每按一次 Backspace，新內容必須是按之前內容的前綴（游標在尾端、只少了結尾），否則有人在改，停手。
      string value = InputValue(t);
      if (!IsSubsequence(value, text)) return false;
      for (int i = 0; i <= text.Length && value.Length > 0; i++) {
        PostMessageW(window, WmKeyDown, (IntPtr)VkBack, (IntPtr)0x000E0001);
        PostMessageW(window, WmKeyUp, (IntPtr)VkBack, unchecked((IntPtr)(int)0xC00E0001));
        Stopwatch watch = Stopwatch.StartNew();
        string before = value;
        while ((value = InputValue(t)).Length >= before.Length && watch.ElapsedMilliseconds < BackspaceWaitMs) Thread.Sleep(20);
        if (value.Length >= before.Length || !before.StartsWith(value, StringComparison.Ordinal)) return false;
      }
      return value.Length == 0;
    } catch (Exception) {
      return false;
    }
  }

  // 送出動作：輸入框 Value 等於 text、鍵盤焦點在輸入框（〈實測〉第 6 項：搜尋列開著時焦點在搜尋框），才把 Enter 用 PostMessage
  // 送到這個聊天室所在視窗的頂層 hwnd（確認屬於 LINE 程序）。按鍵只進 LINE 的這個視窗，不經過全域輸入。
  // 等焦點的期間使用者可能切換聊天室或焦點（第 1 輪審查 P1-5）：焦點到了之後重新取得畫面、重新定位（標題、分頁、輸入框），
  // 要求還是同一個視窗、同一個輸入框元素（RuntimeId 相同），而且這個輸入框有焦點、Value 等於 text，才立刻送鍵；送鍵前的訊息清單也在這時讀。
  // 剩下的空窗是「最後一次確認」到「LINE 處理 PostMessage 的按鍵」之間（同一個程序內連續的呼叫，毫秒級），F3 已寫明。
  // inputTick（set_text、paste_image 回傳）：入口和 PostMessage 前各比一次最後輸入 tick，使用者在這期間有操作就清掉自己的字、不送鍵。
  // 背景模式（2026-12-09）：輸入框沒有鍵盤焦點（LINE 不在前景時一律如此）就先背景點擊輸入框，不用 UIA SetFocus（會切前景）。
  // 背景點擊後讀不到 HasKeyboardFocus（不在前景），改以「重新定位後同一個輸入框、Value 等於 text」為準；Enter 之後由 check_result 確認。
  // 拿不到輸入框矩形時才退回 SetFocus（前景）。
  static Dictionary<string, object> SendEnter(Profile profile, Scene scene, LineProcess line, string title, string text, uint? inputTick) {
    if (inputTick.HasValue) StartGapWatch(inputTick.Value);
    InputTarget t = LocateInput(profile, scene, title);
    if (!String.Equals(InputValue(t), text, StringComparison.Ordinal)) throw new UiaFailure("uia_send_input_mismatch");
    IntPtr window = TopWindowHandle(t, line);
    AutomationElement input = t.Input.Element;
    bool background = !input.Current.HasKeyboardFocus && BackgroundClick(t, window);
    IntPtr clearWindow = background ? window : IntPtr.Zero;
    if (inputTick.HasValue) AbortIfInput(t, clearWindow, text, inputTick.Value);
    if (!background && !input.Current.HasKeyboardFocus) {
      try {
        input.SetFocus();
      } catch (InvalidOperationException) {
        throw new UiaFailure("uia_send_focus_failed");
      }
      Stopwatch focusWatch = Stopwatch.StartNew();
      while (!input.Current.HasKeyboardFocus) {
        if (focusWatch.ElapsedMilliseconds >= FocusWaitMs) throw new UiaFailure("uia_send_focus_failed");
        Thread.Sleep(FocusPollMs);
      }
    }
    // 送鍵前重新定位並確認目標沒有變。
    InputTarget now = LocateInput(profile, Observe(line, profile), title);
    if (TopWindowHandle(now, line) != window || !Automation.Compare(now.Input.Element, input)) throw new UiaFailure("uia_send_target_changed");
    if (!background && !now.Input.Element.Current.HasKeyboardFocus) throw new UiaFailure("uia_send_focus_failed");
    if (!String.Equals(InputValue(now), text, StringComparison.Ordinal)) throw new UiaFailure("uia_send_input_mismatch");
    string beforePrev, beforeLast;
    int beforeCount = MessageSnapshot(profile, now.Chat.Tree, out beforePrev, out beforeLast);
    List<string> beforeTail = MessageTail(profile, now.Chat.Tree, MediaTailSize);
    if (inputTick.HasValue) AbortIfInput(now, clearWindow, text, inputTick.Value);
    if (!PostMessageW(window, WmKeyDown, (IntPtr)VkReturn, (IntPtr)ReturnDownLParam)) throw new UiaFailure("uia_send_post_failed");
    PostMessageW(window, WmKeyUp, (IntPtr)VkReturn, (IntPtr)ReturnUpLParam);
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["window"] = now.Chat.Window;
    r["beforeCount"] = beforeCount;
    r["beforeLast"] = beforeLast;
    r["beforeTail"] = beforeTail;
    r["mode"] = background ? "background" : "foreground";
    return r;
  }

  // 聊天室所在視窗的頂層 hwnd，並確認屬於 LINE 程序。
  static IntPtr TopWindowHandle(InputTarget t, LineProcess line) {
    IntPtr window = new IntPtr(t.Chat.Tree.Nodes[0].Element.Current.NativeWindowHandle);
    uint pid;
    if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0 || !line.ProcessIds.Contains((int)pid)) {
      throw new UiaFailure("uia_send_window_invalid");
    }
    return window;
  }

  // ---------------- T6.3 送圖片、送檔案（F3〈送檔案〉） ----------------

  [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseClipboard();
  [DllImport("user32.dll", SetLastError = true)] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint format);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormatW(string name);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr memory);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr memory);
  [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CopyEnhMetaFileW(IntPtr source, string file);
  [DllImport("gdi32.dll")] static extern bool DeleteEnhMetaFile(IntPtr metafile);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
  delegate bool EnumWindowsProc(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string className, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr wParam, string lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

  const uint CfBitmap = 2, CfMetafilePict = 3, CfDib = 8, CfPalette = 9, CfEnhMetafile = 14;
  const uint GmemMoveable = 0x0002;
  const uint GwOwner = 4;
  const uint WmSetText = 0x000C, WmGetText = 0x000D, WmGetTextLength = 0x000E, WmClose = 0x0010, BmClick = 0x00F5;
  const uint InputKeyboard = 1, KeyEventFKeyUp = 0x0002;
  const ushort VkControl = 0x11, VkV = 0x56;
  const int ClipboardOpenWaitMs = 1000;

  [StructLayout(LayoutKind.Sequential)]
  struct INPUT { public uint Type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)]
  struct InputUnion { [FieldOffset(0)] public MOUSEINPUT Mouse; [FieldOffset(0)] public KEYBDINPUT Keyboard; }
  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT { public int Dx, Dy; public uint MouseData, Flags, Time; public IntPtr ExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT { public ushort Vk, Scan; public uint Flags, Time; public IntPtr ExtraInfo; }

  // 剪貼簿備份：HGLOBAL 的格式複製位元組，EMF 用 CopyEnhMetaFile。CF_BITMAP、CF_METAFILEPICT、CF_PALETTE 由 Windows 從 DIB／EMF 合成，
  // 不另外備份；owner-display、GDI 物件、私有格式無法複製，記在 Dropped（還原後少了這些格式）。
  // Sequence：備份時（持有剪貼簿時取得）的版本；放圖片前核對，不同代表備份已過期，不動剪貼簿。
  sealed class ClipboardBackup {
    public readonly List<KeyValuePair<uint, byte[]>> Data = new List<KeyValuePair<uint, byte[]>>();
    public IntPtr Emf = IntPtr.Zero;
    public int Dropped;
    public uint Sequence;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateWindowExW(uint exStyle, string className, string windowName, uint style, int x, int y, int width, int height,
    IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
  static readonly IntPtr HwndMessage = new IntPtr(-3);
  const int FileDialogSettleMs = 300;   // 選檔視窗切換資料夾後，再等一下才寫入完整路徑

  // 剪貼簿的 owner：自己建立的 message-only 視窗。OpenClipboard(NULL) 後 EmptyClipboard 會讓 owner 變成 NULL，SetClipboardData 依文件會失敗
  // （T6.3 第 1 輪審查 P1）；用自己的 hwnd 當 owner，之後也用「owner 還是這個 hwnd」確認剪貼簿還是自己寫的（別的程式寫入就會換 owner）。
  static IntPtr CreateClipboardOwner() {
    IntPtr window = CreateWindowExW(0, "STATIC", "LineUiaClipboard", 0, 0, 0, 0, 0, HwndMessage, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (window == IntPtr.Zero) throw new UiaFailure("uia_clipboard_busy");
    return window;
  }

  static void OpenClipboardWait(IntPtr owner) {
    Stopwatch watch = Stopwatch.StartNew();
    while (!OpenClipboard(owner)) {
      if (watch.ElapsedMilliseconds >= ClipboardOpenWaitMs) throw new UiaFailure("uia_clipboard_busy");
      Thread.Sleep(20);
    }
  }

  static ClipboardBackup BackupClipboard(IntPtr owner) {
    var backup = new ClipboardBackup();
    OpenClipboardWait(owner);
    try {
      backup.Sequence = GetClipboardSequenceNumber();
      uint format = 0;
      while ((format = EnumClipboardFormats(format)) != 0) {
        if (format == CfBitmap || format == CfMetafilePict || format == CfPalette) continue;
        if (format == CfEnhMetafile) {
          IntPtr source = GetClipboardData(format);
          IntPtr copy = source == IntPtr.Zero ? IntPtr.Zero : CopyEnhMetaFileW(source, null);
          if (copy == IntPtr.Zero) backup.Dropped++; else backup.Emf = copy;
          continue;
        }
        if ((format >= 0x0080 && format <= 0x008F) || (format >= 0x0200 && format <= 0x03FF)) { backup.Dropped++; continue; }
        IntPtr handle = GetClipboardData(format);
        byte[] bytes = handle == IntPtr.Zero ? null : CopyGlobal(handle);
        if (bytes == null) backup.Dropped++; else backup.Data.Add(new KeyValuePair<uint, byte[]>(format, bytes));
      }
    } finally {
      CloseClipboard();
    }
    return backup;
  }

  static byte[] CopyGlobal(IntPtr handle) {
    ulong size = GlobalSize(handle).ToUInt64();
    if (size == 0 || size > int.MaxValue) return null;
    IntPtr p = GlobalLock(handle);
    if (p == IntPtr.Zero) return null;
    try {
      var bytes = new byte[(int)size];
      Marshal.Copy(p, bytes, 0, bytes.Length);
      return bytes;
    } finally {
      GlobalUnlock(handle);
    }
  }

  static bool PutGlobal(uint format, byte[] bytes) {
    IntPtr handle = GlobalAlloc(GmemMoveable, new UIntPtr((ulong)Math.Max(1, bytes.Length)));
    if (handle == IntPtr.Zero) return false;
    IntPtr p = GlobalLock(handle);
    if (p == IntPtr.Zero) { GlobalFree(handle); return false; }
    Marshal.Copy(bytes, 0, p, bytes.Length);
    GlobalUnlock(handle);
    if (SetClipboardData(format, handle) == IntPtr.Zero) { GlobalFree(handle); return false; }
    return true;
  }

  // 已經持有剪貼簿、而且剛 EmptyClipboard 之後：把備份放回去。EMF 交給剪貼簿後就不再屬於自己。
  static bool WriteBackup(ClipboardBackup backup) {
    bool ok = true;
    foreach (KeyValuePair<uint, byte[]> e in backup.Data) ok &= PutGlobal(e.Key, e.Value);
    if (backup.Emf != IntPtr.Zero) {
      if (SetClipboardData(CfEnhMetafile, backup.Emf) == IntPtr.Zero) { ok = false; DeleteEnhMetaFile(backup.Emf); }
      backup.Emf = IntPtr.Zero;
    }
    return ok;
  }

  /// <summary>
  /// 只放自己的圖片（CF_DIB 與 PNG），回傳放入後的 sequence number（自己是 owner 時才有意義）。
  /// - 開啟後先核對 sequence 還是備份時的版本；不同（備份後別人寫過）就不動剪貼簿，丟 uia_clipboard_changed，modified 為 false。
  /// - EmptyClipboard 之後放入失敗：在同一次持有中把備份放回去，丟 uia_clipboard_busy；modified 為 true、restoredInline 表示是否放回成功。
  /// </summary>
  static uint PutImage(IntPtr owner, ClipboardBackup backup, byte[] dib, byte[] png, out bool modified, out bool restoredInline) {
    modified = false;
    restoredInline = false;
    OpenClipboardWait(owner);
    try {
      if (GetClipboardSequenceNumber() != backup.Sequence) throw new UiaFailure("uia_clipboard_changed");
      if (!EmptyClipboard()) throw new UiaFailure("uia_clipboard_busy");
      modified = true;
      if (!PutGlobal(CfDib, dib) || !PutGlobal(RegisterClipboardFormatW("PNG"), png)) {
        restoredInline = EmptyClipboard() && WriteBackup(backup);
        throw new UiaFailure("uia_clipboard_busy").With("restored", restoredInline);
      }
    } finally {
      CloseClipboard();
    }
    uint ours = GetClipboardSequenceNumber();
    if (GetClipboardOwner() != owner) throw new UiaFailure("uia_clipboard_changed");
    return ours;
  }

  // 剪貼簿還是自己放的：owner 是自己的視窗，而且 sequence 是放入後的值。
  static bool StillOurs(IntPtr owner, uint ours) {
    return GetClipboardOwner() == owner && GetClipboardSequenceNumber() == ours;
  }

  // 還原：剪貼簿還是自己放的才還原；否則已經是別人的新內容，不動。
  static bool RestoreClipboard(IntPtr owner, ClipboardBackup backup, uint ours) {
    if (!StillOurs(owner, ours)) { ReleaseBackup(backup); return false; }
    try { OpenClipboardWait(owner); } catch (UiaFailure) { ReleaseBackup(backup); return false; }
    try {
      if (!StillOurs(owner, ours) || !EmptyClipboard()) { ReleaseBackup(backup); return false; }
      return WriteBackup(backup);
    } finally {
      CloseClipboard();
    }
  }

  static void ReleaseBackup(ClipboardBackup backup) {
    if (backup.Emf != IntPtr.Zero) { DeleteEnhMetaFile(backup.Emf); backup.Emf = IntPtr.Zero; }
  }

  // 圖片檔 → CF_DIB（BMP 去掉 14 位元組的檔頭）與 PNG（.png 用原檔，其他轉成 PNG）。
  static void EncodeImage(string path, out byte[] dib, out byte[] png) {
    byte[] raw;
    try {
      var info = new FileInfo(path);
      if (!info.Exists || info.Length < 1 || info.Length > MaxImageBytes) throw new UiaFailure("uia_file_unreadable");
      raw = File.ReadAllBytes(path);
    } catch (UiaFailure) { throw; } catch (Exception) { throw new UiaFailure("uia_file_unreadable"); }
    try {
      using (var input = new MemoryStream(raw))
      using (System.Drawing.Image image = System.Drawing.Image.FromStream(input))
      using (var bitmap = new System.Drawing.Bitmap(image)) {
        using (var bmp = new MemoryStream()) {
          bitmap.Save(bmp, System.Drawing.Imaging.ImageFormat.Bmp);
          byte[] file = bmp.ToArray();
          if (file.Length <= 14) throw new UiaFailure("uia_image_unreadable");
          dib = new byte[file.Length - 14];
          Array.Copy(file, 14, dib, 0, dib.Length);
        }
        if (String.Equals(Path.GetExtension(path), ".png", StringComparison.OrdinalIgnoreCase)) {
          png = raw;
        } else {
          using (var pngStream = new MemoryStream()) {
            bitmap.Save(pngStream, System.Drawing.Imaging.ImageFormat.Png);
            png = pngStream.ToArray();
          }
        }
      }
    } catch (UiaFailure) { throw; } catch (Exception) { throw new UiaFailure("uia_image_unreadable"); }
  }

  static void PressCtrlV() {
    var inputs = new INPUT[4];
    ushort[] keys = new ushort[] { VkControl, VkV, VkV, VkControl };
    for (int i = 0; i < 4; i++) {
      inputs[i].Type = InputKeyboard;
      inputs[i].U.Keyboard.Vk = keys[i];
      inputs[i].U.Keyboard.Flags = i >= 2 ? KeyEventFKeyUp : 0;
    }
    if (SendInput(4, inputs, Marshal.SizeOf(typeof(INPUT))) != 4) throw new UiaFailure("uia_paste_focus_failed");
  }

  // 圖片 (a)：見檔頭。剪貼簿一定在 finally 還原（sequence 沒變才還原）。
  // 送 Ctrl+V 用 SendInput（PostMessage 帶不了 Ctrl 的狀態），所以按之前確認前景視窗就是這個聊天室所在的視窗；
  // 確認和 SendInput 之間的空窗（毫秒級）使用者剛好切走視窗時，Ctrl+V 會貼到別的程式（貼的是這張圖片），F3 寫明。
  // 不打擾使用者：RunLine 已等閒置；按 Ctrl+V 前再比一次（有新輸入就不貼）。Ctrl+V 本身是 SendInput，會更新最後輸入 tick，
  // 所以貼上後重新取基準，回傳給 send_enter 比對。
  static Dictionary<string, object> PasteImage(Profile profile, Scene scene, LineProcess line, string title, string path, int timeoutMs, int pollMs,
      uint idleBaseline, IntPtr foreground) {
    uint pastedTick = idleBaseline;
    InputTarget t = LocateInput(profile, scene, title);
    if (InputValue(t).Length != 0) throw new UiaFailure("uia_state_draft_present");
    if (Alerts(profile, scene).Count != 0) throw new UiaFailure("uia_alert_preexisting");
    IntPtr window = TopWindowHandle(t, line);
    byte[] dib, png;
    EncodeImage(path, out dib, out png);
    IntPtr owner = CreateClipboardOwner();
    ClipboardBackup backup = null;
    uint ours = 0;
    bool placed = false;
    bool restored = false;
    bool background = false;
    try {
      backup = BackupClipboard(owner);
      bool modified, restoredInline;
      try {
        ours = PutImage(owner, backup, dib, png, out modified, out restoredInline);
      } catch (UiaFailure) {
        // 沒有改過剪貼簿，或已在同一次持有中放回備份：不要再認領目前的剪貼簿（第 1 輪審查 P1）。
        ReleaseBackup(backup);
        throw;
      }
      placed = true;
      AutomationElement input = t.Input.Element;
      // 0.1.48：LINE 不在前景時先走背景貼上（PostMessage 右鍵輸入框 → 選單 Invoke「貼上」），不切前景、不產生輸入。
      // 選單沒出來、沒有可用的「貼上」：關掉選單，改走下面的 Ctrl+V。已經 Invoke 就不再 Ctrl+V（避免貼兩次），由 Value 判斷結果。
      if (GetForegroundWindow() != window && profile.InputMenu != null) {
        if (!StillOurs(owner, ours)) throw new UiaFailure("uia_clipboard_changed");
        background = BackgroundPaste(profile.InputMenu, line, t, window);
      }
      // 0.1.47：前景不是 LINE 時，UIA SetFocus 為了越過前景鎖會自己送一次 Alt，更新最後輸入 tick，下面的比對就誤判成使用者輸入
      // （測試電腦 0.1.46：前景是記事本／Explorer 時幾乎每次 uia_user_input）。先比一次輸入，再用 AttachThreadInput 把聊天室視窗切到前景（不產生輸入）。
      if (!background && GetForegroundWindow() != window) {
        if (LastInputTick() != idleBaseline) throw new UiaFailure("uia_user_input").With("cleared", true);
        AttachedSetForeground(window);
      }
      if (!background) {
        if (!input.Current.HasKeyboardFocus) {
          try { input.SetFocus(); } catch (InvalidOperationException) { throw new UiaFailure("uia_paste_focus_failed"); }
          Stopwatch focusWatch = Stopwatch.StartNew();
          while (!input.Current.HasKeyboardFocus) {
            if (focusWatch.ElapsedMilliseconds >= FocusWaitMs) throw new UiaFailure("uia_paste_focus_failed");
            Thread.Sleep(FocusPollMs);
          }
        }
        InputTarget now = LocateInput(profile, Observe(line, profile), title);
        if (TopWindowHandle(now, line) != window || !Automation.Compare(now.Input.Element, input)) throw new UiaFailure("uia_send_target_changed");
        if (InputValue(now).Length != 0) throw new UiaFailure("uia_state_draft_present");
        if (!now.Input.Element.Current.HasKeyboardFocus || GetForegroundWindow() != window) throw new UiaFailure("uia_paste_focus_failed");
        if (!StillOurs(owner, ours)) throw new UiaFailure("uia_clipboard_changed");
        if (LastInputTick() != idleBaseline) throw new UiaFailure("uia_user_input").With("cleared", true);
        PressCtrlV();
        pastedTick = LastInputTick();
        InputCursor = CursorNow();
      }
      IntPtr clearWindow = background ? window : IntPtr.Zero;
      Stopwatch watch = Stopwatch.StartNew();
      while (true) {
        Scene seen = Observe(line, profile);
        List<Node> alerts = Alerts(profile, seen);
        if (alerts.Count > 0) {
          if (!CloseAlerts(profile, line, alerts)) throw new UiaFailure("uia_alert_close_failed");
          throw new UiaFailure("uia_paste_alert").With("cleared", ClearOwn(LocateInput(profile, Observe(line, profile), title), clearWindow, profile.ImageDraftValue));
        }
        InputTarget current = LocateInput(profile, seen, title);
        string value = InputValue(current);
        if (String.Equals(value, profile.ImageDraftValue, StringComparison.Ordinal)) break;
        if (watch.ElapsedMilliseconds >= timeoutMs) throw new UiaFailure("uia_paste_mismatch").With("cleared", ClearOwn(current, clearWindow, profile.ImageDraftValue));
        Thread.Sleep(pollMs);
      }
    } finally {
      if (placed) restored = RestoreClipboard(owner, backup, ours);
      DestroyWindow(owner);
    }
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["window"] = t.Chat.Window;
    r["restored"] = restored;
    r["droppedFormats"] = backup.Dropped;
    // 背景貼上沒有切前景，send_enter 也走背景，不需要比對使用者輸入（同 set_text 的背景模式）。
    r["inputTick"] = background ? null : (object)(long)pastedTick;
    AddInputCursor(r, !background);
    r["prevForeground"] = foreground.ToInt64();
    r["mode"] = background ? "background" : "foreground";
    return r;
  }

  // ---------------- 0.1.48 背景貼上（測試電腦實驗：PostMessage 右鍵輸入框 → LcContextMenu「貼上」Invoke，前景與最後輸入 tick 都不變） ----------------
  const uint WmMouseMove = 0x0200, WmRButtonDown = 0x0204, WmRButtonUp = 0x0205;
  const int MkRButton = 0x0002;
  const int MenuWaitMs = 1500, MenuCloseWaitMs = 500, MenuPollMs = 30;

  // 回 true：已 Invoke「貼上」（之後不可再 Ctrl+V）。回 false：沒有貼（沒有右鍵、選單沒出來、沒有可用的「貼上」），選單已關。
  static bool BackgroundPaste(InputMenuSpec spec, LineProcess line, InputTarget t, IntPtr window) {
    System.Windows.Rect r;
    try { r = t.Input.Element.Current.BoundingRectangle; } catch (Exception) { return false; }
    if (r.IsEmpty || r.Width < 40 || r.Height < 12 || Double.IsInfinity(r.X) || Double.IsInfinity(r.Y)) return false;
    POINT p;
    if (!ToClient(window, r.X + r.Width / 2, r.Y + r.Height / 2, out p)) return false;
    if (InputValue(t).Length != 0) throw new UiaFailure("uia_state_draft_present");
    HashSet<IntPtr> before = new HashSet<IntPtr>(InputMenus(spec, line));
    IntPtr lParam = (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
    PostMessageW(window, WmMouseMove, IntPtr.Zero, lParam);
    if (!PostMessageW(window, WmRButtonDown, (IntPtr)MkRButton, lParam)) return false;
    Thread.Sleep(BackgroundClickMs);
    PostMessageW(window, WmRButtonUp, IntPtr.Zero, lParam);
    IntPtr menu = IntPtr.Zero;
    Stopwatch watch = Stopwatch.StartNew();
    while (menu == IntPtr.Zero && watch.ElapsedMilliseconds < MenuWaitMs) {
      Thread.Sleep(MenuPollMs);
      foreach (IntPtr m in InputMenus(spec, line)) if (!before.Contains(m)) { menu = m; break; }
    }
    if (menu == IntPtr.Zero) return false;
    bool invoked = false;
    try {
      AutomationElement root = AutomationElement.FromHandle(menu);
      AutomationElementCollection items = root.FindAll(TreeScope.Descendants,
        new PropertyCondition(AutomationElement.ClassNameProperty, spec.ItemClass));
      foreach (AutomationElement item in items) {
        if (!spec.PasteName.Contains(item.Current.Name) || !item.Current.IsEnabled) continue;
        object pattern;
        if (!item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) break;
        ((InvokePattern)pattern).Invoke();
        invoked = true;
        break;
      }
    } catch (Exception) {
      // 讀選單失敗：沒有 Invoke 就當成沒有貼。
    } finally {
      CloseMenu(menu);
    }
    return invoked;
  }

  // LINE 程序的可見頂層視窗中，UIA ClassName 是右鍵選單的。
  static List<IntPtr> InputMenus(InputMenuSpec spec, LineProcess line) {
    var found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr w, IntPtr param) {
      if (!IsWindowVisible(w)) return true;
      uint pid;
      if (GetWindowThreadProcessId(w, out pid) == 0 || !line.ProcessIds.Contains((int)pid)) return true;
      try {
        if (String.Equals(AutomationElement.FromHandle(w).Current.ClassName, spec.MenuClass, StringComparison.Ordinal)) found.Add(w);
      } catch (Exception) {
        // 視窗剛關掉。
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // Invoke 之後選單不會自己關（實測）：對選單 hwnd PostMessage Esc，等它不可見。
  static void CloseMenu(IntPtr menu) {
    PostMessageW(menu, WmKeyDown, (IntPtr)VkEscape, (IntPtr)EscapeDownLParam);
    PostMessageW(menu, WmKeyUp, (IntPtr)VkEscape, unchecked((IntPtr)EscapeUpLParam));
    Stopwatch watch = Stopwatch.StartNew();
    while (IsWindow(menu) && IsWindowVisible(menu) && watch.ElapsedMilliseconds < MenuCloseWaitMs) Thread.Sleep(MenuPollMs);
  }

  // ---------------- 不打擾使用者（2026-12-09；F3〈待補研究〉R7、R8） ----------------
  // GetLastInputInfo 是這個工作階段最後一次鍵盤或滑鼠輸入的 tick（不需要 hook）。UIA SetValue、SetFocus、PostMessage 不會更新它；
  // SendInput（Ctrl+V）會。tick 是 32 位元會繞回，一律 unchecked 相減。
  const int DefaultIdleMs = 1500;
  const int DefaultIdleWaitMs = 10000;
  // open_chat 在 LINE 前景時會換掉使用者正在看的聊天室，退回 Invoke 時會切前景；find_chat 切「全部」篩選會切前景。
  // 使用者正在打字（注音組字中停下來選字也算）時這些步驟會取消組字，所以動手前等使用者閒置 GuardIdleMs。
  // 別的程式的組字狀態讀不到，只能用較長的閒置時間降低機率。等不到回 uia_user_active。
  const int GuardIdleMs = 5000;
  const int GuardIdleWaitMs = 20000;
  const int MaxIdleWaitMs = 60000;
  // 0.1.40：15 ms。輪詢間隔長時，來回移動的滑鼠兩次取樣可能剛好在同一點，被當成原地輸入而重新計時（0.1.39 測試電腦 A2：±15 px 來回移動）。
  const int IdlePollMs = 15;

  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

  static uint LastInputTick() {
    var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
    if (!GetLastInputInfo(ref info)) throw new UiaFailure("uia_internal");
    return info.dwTime;
  }

  // 純函式：baseline 有值而最後輸入不等於它（期間有新輸入）→ abort；距最後輸入已滿 idleMs → proceed；否則 wait。
  internal static string DecideInputGate(uint now, uint lastInput, uint? baseline, int idleMs) {
    if (baseline.HasValue && lastInput != baseline.Value) return "abort";
    return unchecked(now - lastInput) >= (uint)idleMs ? "proceed" : "wait";
  }

  // 0.1.38：基準 tick 時的游標位置（實體像素）。基準之後的輸入伴隨游標移動時，當成單純移動滑鼠，不中止填字或送鍵；
  // 使用者真的在輸入框打了字時，send_enter 的「Value 必須等於 text」會擋下。send_enter 由請求的 inputCursorX/Y 帶入。
  internal static ScreenPoint? InputCursor;
  [DllImport("user32.dll")] static extern bool GetCursorPos(out ScreenPoint point);

  static ScreenPoint? CursorNow() {
    ScreenPoint p;
    return GetCursorPos(out p) ? (ScreenPoint?)p : null;
  }

  // 純函式：基準之後有輸入（tickChanged），而且游標位置和基準相同（或任一個不知道）→ 算使用者的操作；游標移動過 → 單純移動滑鼠。
  internal static bool CountsAsUserInput(bool tickChanged, ScreenPoint? baseline, ScreenPoint? now) {
    if (!tickChanged) return false;
    if (!baseline.HasValue || !now.HasValue) return true;
    return baseline.Value.X == now.Value.X && baseline.Value.Y == now.Value.Y;
  }

  // 0.1.41：輸入監看。每 WatchPollMs 取樣最後輸入 tick 與游標；tick 變了而游標沒動 → 使用者的按鍵或原地點擊。
  // 只比對基準點和目前點時，來回移動的滑鼠兩點常常重合，被當成使用者輸入（0.1.40 測試電腦 A2：±15 px 來回移動回 uia_user_input）。
  const int WatchPollMs = 5;
  const int GapWatchMs = 300;

  sealed class InputWatch {
    volatile bool userInput;
    public bool UserInput { get { return userInput; } }

    public static InputWatch Start() {
      var w = new InputWatch();
      var thread = new Thread(w.Run);
      thread.IsBackground = true;
      thread.Start();
      return w;
    }

    void Run() {
      uint seen = LastInputTick();
      ScreenPoint? cursor = CursorNow();
      while (true) {
        Thread.Sleep(WatchPollMs);
        uint last;
        try { last = LastInputTick(); } catch (UiaFailure) { userInput = true; return; }
        ScreenPoint? now = CursorNow();
        if (last != seen) {
          if (CountsAsUserInput(true, cursor, now)) userInput = true;
          seen = last;
        }
        cursor = now;
      }
    }
  }

  // 這個程序裡的監看（等到閒置或 send_enter 入口時開始，程序結束時一起結束）。
  static InputWatch Watch;

  // send_enter 入口：開始監看。set_text 結束到 send_enter 之間（另一個程序）有輸入時，多看 GapWatchMs：
  // 那段期間的單一按鍵看不到，打進輸入框的字由「Value 必須等於 text」擋下。
  static void StartGapWatch(uint baseline) {
    Watch = InputWatch.Start();
    if (LastInputTick() != baseline) Thread.Sleep(GapWatchMs);
  }

  // 基準之後是否有使用者的操作（按鍵、原地點擊）。有監看時用監看的結果；沒有時比對基準點和目前點。
  static bool UserInputSince(uint baseline) {
    if (Watch != null) return Watch.UserInput;
    bool changed = DecideInputGate(unchecked((uint)Environment.TickCount), LastInputTick(), baseline, 0) == "abort";
    return CountsAsUserInput(changed, InputCursor, CursorNow());
  }

  // 等使用者閒置 idleMs；waitMs 內等不到回 uia_user_active（還沒碰 LINE）。回傳閒置時的最後輸入 tick（之後比對的基準），同時記下游標位置。
  // 0.1.39：輪詢之間的輸入伴隨游標移動時當成單純移動滑鼠，不重新計時（0.1.38 測試電腦 A2：移動滑鼠 9 秒，送出就晚了 9 秒）。
  static uint WaitIdle(int idleMs, int waitMs) {
    Stopwatch watch = Stopwatch.StartNew();
    uint seen = LastInputTick();
    uint effective = seen;
    ScreenPoint? cursor = CursorNow();
    while (true) {
      uint last = LastInputTick();
      ScreenPoint? now = CursorNow();
      if (last != seen) {
        if (CountsAsUserInput(true, cursor, now)) effective = last;
        seen = last;
      }
      cursor = now;
      if (DecideInputGate(unchecked((uint)Environment.TickCount), effective, null, idleMs) == "proceed") {
        InputCursor = now;
        Watch = InputWatch.Start();
        return last;
      }
      if (watch.ElapsedMilliseconds >= waitMs) throw new UiaFailure("uia_user_active");
      Thread.Sleep(IdlePollMs);
    }
  }

  // 基準之後有新輸入：只清掉自己填的字（ClearOwnText），回 uia_user_input，不送鍵。
  // 清字用 SetValue，會把 LINE 拉回前景，蓋掉使用者剛切過去的視窗（2026-12-09 測試電腦 Alt+Tab 實測）：
  // 清字前記下使用者當下的前景視窗，清完前景變了就還給它。
  // window 不是 Zero（背景模式）時用背景 Backspace 清字，不會碰前景。
  static void AbortIfInput(InputTarget t, IntPtr window, string text, uint baseline) {
    if (!UserInputSince(baseline)) return;
    IntPtr userWindow = GetForegroundWindow();
    bool cleared = ClearOwn(t, window, text);
    string returned = ReturnForeground(userWindow);
    throw new UiaFailure("uia_user_input").With("cleared", cleared).With("foreground", returned);
  }

  // 前景不是 window 時把它還給 window，依序試：SetForegroundWindow；把這個執行緒的輸入暫時接到目前前景視窗的執行緒
  // （AttachThreadInput）後再 SetForegroundWindow（不產生輸入）；UIA SetFocus（越過前景鎖時會自己送一次 Alt）。
  // 回傳 unchanged／set_foreground／attach_input／uia_focus／failed。
  // 前景切換是非同步的：呼叫後最多等 ForegroundSettleMs 再判斷（0.1.9 實測：前景已回到 LineBridge 視窗，但立刻讀到的還是 LINE，log 記成 restored=false）。
  static string ReturnForeground(IntPtr window) {
    if (window == IntPtr.Zero || !IsWindow(window) || GetForegroundWindow() == window) return "unchanged";
    if (SetForegroundWindow(window) && ForegroundBecomes(window)) return "set_foreground";
    if (AttachedSetForeground(window)) return "attach_input";
    try {
      AutomationElement.FromHandle(window).SetFocus();
    } catch (Exception) {
      // 沒有焦點可設（例如頂層元素不接受焦點）。
    }
    return ForegroundBecomes(window) ? "uia_focus" : "failed";
  }

  static bool AttachedSetForeground(IntPtr window) {
    IntPtr current = GetForegroundWindow();
    if (current == IntPtr.Zero) return false;
    uint pid;
    uint foregroundThread = GetWindowThreadProcessId(current, out pid);
    uint self = GetCurrentThreadId();
    if (foregroundThread == 0 || foregroundThread == self) return false;
    if (!AttachThreadInput(self, foregroundThread, true)) return false;
    try {
      BringWindowToTop(window);
      SetForegroundWindow(window);
    } finally {
      AttachThreadInput(self, foregroundThread, false);
    }
    return ForegroundBecomes(window);
  }

  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool doAttach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  const int ForegroundSettleMs = 500;

  static bool ForegroundBecomes(IntPtr window) {
    Stopwatch watch = Stopwatch.StartNew();
    while (GetForegroundWindow() != window) {
      if (watch.ElapsedMilliseconds >= ForegroundSettleMs) return false;
      Thread.Sleep(25);
    }
    return true;
  }

  // 純函式：prev 不存在 → skip_invalid；prev 本來就是 LINE → skip_was_line；目前前景不是 LINE（使用者已自己切走）→ skip_user_moved；否則 restore。
  internal static string DecideRestore(bool prevValid, bool prevIsLine, bool currentIsLine) {
    if (!prevValid) return "skip_invalid";
    if (prevIsLine) return "skip_was_line";
    return currentIsLine ? "restore" : "skip_user_moved";
  }

  static bool IsLineWindow(IntPtr window, LineProcess line) {
    uint pid;
    return window != IntPtr.Zero && GetWindowThreadProcessId(window, out pid) != 0 && line.ProcessIds.Contains((int)pid);
  }

  // 送完（結果確定後）把前景還給動手前的視窗。先 SetForegroundWindow；被前景鎖擋下時改用 UIA SetFocus（實測能越過前景鎖）。
  static Dictionary<string, object> RestoreForeground(LineProcess line, long prevValue) {
    IntPtr prev = new IntPtr(prevValue);
    bool prevValid = prev != IntPtr.Zero && IsWindow(prev);
    string decision = DecideRestore(prevValid, prevValid && IsLineWindow(prev, line), IsLineWindow(GetForegroundWindow(), line));
    string method = null;
    if (decision == "restore") {
      string returned = ReturnForeground(prev);
      method = returned == "set_foreground" || returned == "uia_focus" || returned == "attach_input" ? returned : null;
    }
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["decision"] = decision;
    r["restored"] = method != null;
    r["method"] = method;
    return r;
  }

  static string ClassOf(IntPtr window) {
    var name = new StringBuilder(256);
    return GetClassNameW(window, name, name.Capacity) > 0 ? name.ToString() : "";
  }

  static string TextOf(IntPtr window) {
    int length = (int)SendMessageW(window, WmGetTextLength, IntPtr.Zero, IntPtr.Zero);
    if (length < 0 || length > 32767) return null;
    var text = new StringBuilder(length + 1);
    SendMessageW(window, WmGetText, new IntPtr(text.Capacity), text);
    return text.ToString();
  }

  // 這個視窗擁有的選檔視窗（Win32 class 與白名單相同、owner 是 owner、屬於 LINE 程序）。
  static List<IntPtr> FileDialogs(FileDialogSpec spec, LineProcess line, IntPtr owner) {
    var found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr w, IntPtr param) {
      uint pid;
      if (GetWindow(w, GwOwner) == owner && GetWindowThreadProcessId(w, out pid) != 0 && line.ProcessIds.Contains((int)pid)
          && ClassOf(w) == spec.ClassName) found.Add(w);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // 選檔視窗跳出的訊息框（例如「找不到檔案」）：LINE 程序、owner 是選檔視窗、class 與選檔視窗相同（#32770）、可見。
  // 選檔視窗平常就擁有隱藏的視窗（IME 等），不能全部算進來（T6.3 實機 r3 A2）。
  static List<IntPtr> OwnedPopups(FileDialogSpec spec, LineProcess line, IntPtr owner) {
    var found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr w, IntPtr param) {
      uint pid;
      if (GetWindow(w, GwOwner) == owner && GetWindowThreadProcessId(w, out pid) != 0 && line.ProcessIds.Contains((int)pid)
          && IsWindowVisible(w) && ClassOf(w) == spec.ClassName) found.Add(w);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // 關閉選檔視窗跳出的訊息框與選檔視窗本身（都用 WM_CLOSE，不按任何鈕）。
  // 先關訊息框（等它消失），再關選檔視窗，都要確認消失。afterOpen：已經按過最後一次「開啟」，關不掉時不確定有沒有送出，回 stuck。
  static UiaFailure ClosePopupsAndDialog(FileDialogSpec spec, LineProcess line, IntPtr dialog, string code, bool afterOpen) {
    bool closed = WaitClosed(OwnedPopups(spec, line, dialog)) && WaitClosed(new List<IntPtr> { dialog });
    if (closed) return new UiaFailure(code);
    if (afterOpen) return code == "uia_file_dialog_stuck" ? new UiaFailure(code) : new UiaFailure("uia_file_dialog_stuck").With("cause", code);
    return new UiaFailure("uia_file_dialog_close_failed").With("cause", code);
  }

  // 寫入檔名欄並讀回核對。
  static bool SetEditText(IntPtr edit, string text) {
    SendMessageW(edit, WmSetText, IntPtr.Zero, text);
    return String.Equals(TextOf(edit), text, StringComparison.Ordinal);
  }

  // 選檔視窗的直接子層按鈕：GetDlgItem 拿到的 hwnd 的父視窗是對話框、class 是 Button、ctrlId 相同、文字完全相等。
  // 不用 UIA 的 AutomationId（檔案清單項目的 AutomationId 也是 1、2…，T6.1 誤送事故）。
  static IntPtr DialogButton(IntPtr dialog, int id, string text) {
    IntPtr button = GetDlgItem(dialog, id);
    if (button == IntPtr.Zero || GetParent(button) != dialog || ClassOf(button) != "Button" || GetDlgCtrlID(button) != id) return IntPtr.Zero;
    return String.Equals(TextOf(button), text, StringComparison.Ordinal) ? button : IntPtr.Zero;
  }

  // 檔名欄：ComboBoxEx32 → ComboBox → Edit，ctrlId 都是 fileNameId，每一層的父視窗都是上一層（測試電腦實測）。
  static IntPtr FileNameEdit(IntPtr dialog, int id) {
    IntPtr ex = GetDlgItem(dialog, id);
    if (ex == IntPtr.Zero || GetParent(ex) != dialog || ClassOf(ex) != "ComboBoxEx32") return IntPtr.Zero;
    IntPtr combo = FindWindowExW(ex, IntPtr.Zero, "ComboBox", null);
    if (combo == IntPtr.Zero || GetDlgCtrlID(combo) != id || FindWindowExW(ex, combo, "ComboBox", null) != IntPtr.Zero) return IntPtr.Zero;
    IntPtr edit = FindWindowExW(combo, IntPtr.Zero, "Edit", null);
    if (edit == IntPtr.Zero || GetDlgCtrlID(edit) != id || FindWindowExW(combo, edit, "Edit", null) != IntPtr.Zero) return IntPtr.Zero;
    return edit;
  }

  // 對選檔視窗送 WM_CLOSE，等 AlertCloseWaitMs 確認它消失。關不掉時回 uia_file_dialog_close_failed（選檔視窗還開著，要使用者處理；
  // 原本的代碼放在 cause，TS 端串成「代碼:下層代碼」）。最後一次按「開啟」之後的失敗不走這裡，關不掉時是 stuck（ClosePopupsAndDialog 的 afterOpen）。
  static UiaFailure CloseDialog(IntPtr dialog, string code) {
    return WaitClosed(new List<IntPtr> { dialog }) ? new UiaFailure(code) : new UiaFailure("uia_file_dialog_close_failed").With("cause", code);
  }

  static bool WaitClosed(List<IntPtr> windows) {
    foreach (IntPtr w in windows) if (IsWindow(w)) PostMessageW(w, WmClose, IntPtr.Zero, IntPtr.Zero);
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      if (windows.TrueForAll(delegate (IntPtr w) { return !IsWindow(w); })) return true;
      if (watch.ElapsedMilliseconds >= AlertCloseWaitMs) return false;
      Thread.Sleep(50);
    }
  }

  // 檔案 (b)：見檔頭。只操作 #32770 的直接子層 HWND；任何一項核對失敗就 WM_CLOSE（等同取消），不猜、不碰檔案清單。
  // 按「開啟」就會送出（P5），所以所有核對都在 BM_CLICK 之前完成。回傳 Invoke 前的訊息清單，給結果檢查用。
  static Dictionary<string, object> SendFile(Profile profile, Scene scene, LineProcess line, string title, string path, int dialogTimeoutMs, int pollMs) {
    FileDialogSpec spec = profile.FileDialog;
    InputTarget t = LocateInput(profile, scene, title);
    if (InputValue(t).Length != 0) throw new UiaFailure("uia_state_draft_present");
    if (Alerts(profile, scene).Count != 0) throw new UiaFailure("uia_alert_preexisting");
    IntPtr window = TopWindowHandle(t, line);
    if (FileDialogs(spec, line, window).Count != 0) throw new UiaFailure("uia_file_dialog_preexisting");
    List<Node> buttons = t.Chat.Tree.Nodes.FindAll(delegate (Node n) {
      return Matches(profile.SendFileButton, n) && profile.SendFileName.Contains(LiveName(n));
    });
    object invokePattern;
    if (buttons.Count != 1 || !buttons[0].Element.TryGetCurrentPattern(InvokePattern.Pattern, out invokePattern)) {
      throw new UiaFailure("uia_file_button_not_found").With("matched", buttons.Count);
    }
    string beforePrev, beforeLast;
    int beforeCount = MessageSnapshot(profile, t.Chat.Tree, out beforePrev, out beforeLast);
    List<string> beforeTail = MessageTail(profile, t.Chat.Tree, MediaTailSize);
    try {
      ((InvokePattern)invokePattern).Invoke();
    } catch (ElementNotAvailableException) {
      throw;
    } catch (Exception) {
      throw new UiaFailure("uia_invoke_failed");
    }
    Stopwatch watch = Stopwatch.StartNew();
    List<IntPtr> dialogs;
    while ((dialogs = FileDialogs(spec, line, window)).Count == 0) {
      if (watch.ElapsedMilliseconds >= dialogTimeoutMs) throw new UiaFailure("uia_file_dialog_not_found");
      Thread.Sleep(pollMs);
    }
    if (dialogs.Count != 1) {
      if (!WaitClosed(dialogs)) throw new UiaFailure("uia_file_dialog_close_failed").With("cause", "uia_file_dialog_ambiguous");
      throw new UiaFailure("uia_file_dialog_ambiguous");
    }
    IntPtr dialog = dialogs[0];
    if (!String.Equals(TextOf(dialog), spec.Title, StringComparison.Ordinal)) throw CloseDialog(dialog, "uia_file_dialog_mismatch");
    IntPtr open = DialogButton(dialog, spec.OpenId, spec.OpenText);
    IntPtr cancel = DialogButton(dialog, spec.CancelId, spec.CancelText);
    if (open == IntPtr.Zero || cancel == IntPtr.Zero) throw CloseDialog(dialog, "uia_file_dialog_button_mismatch");
    IntPtr edit = FileNameEdit(dialog, spec.FileNameId);
    if (edit == IntPtr.Zero) throw CloseDialog(dialog, "uia_file_dialog_edit_not_found");
    // 第 1 段：先切到檔案所在的資料夾。選檔視窗收到完整路徑時，會在切換資料夾完成前就在原本的資料夾找檔名，
    // 跳出「找不到檔案」（T6.3 實機 A2）。資料夾路徑（結尾是 \）按「開啟」只會切換資料夾，不會送出。
    string folder = Path.GetDirectoryName(path);
    if (String.IsNullOrEmpty(folder)) throw CloseDialog(dialog, "uia_file_dialog_text_mismatch");
    string folderText = folder.EndsWith("\\", StringComparison.Ordinal) ? folder : folder + "\\";
    if (!SetEditText(edit, folderText)) throw CloseDialog(dialog, "uia_file_dialog_text_mismatch");
    if (!PostMessageW(open, BmClick, IntPtr.Zero, IntPtr.Zero)) throw CloseDialog(dialog, "uia_file_dialog_button_mismatch");
    Stopwatch navigateWatch = Stopwatch.StartNew();
    while (true) {
      // 資料夾路徑不應該讓選檔視窗關閉；關了代表狀態不明（沒有選檔案，但不猜），當成 stuck。
      if (!IsWindow(dialog)) throw new UiaFailure("uia_file_dialog_stuck");
      if (OwnedPopups(spec, line, dialog).Count != 0) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_navigate_failed", false);
      IntPtr current = FileNameEdit(dialog, spec.FileNameId);
      if (current != IntPtr.Zero && !String.Equals(TextOf(current), folderText, StringComparison.Ordinal)) break;
      if (navigateWatch.ElapsedMilliseconds >= dialogTimeoutMs) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_navigate_failed", false);
      Thread.Sleep(pollMs);
    }
    Thread.Sleep(FileDialogSettleMs);
    // 第 2 段：重新核對按鈕與檔名欄，寫入完整路徑並讀回。
    open = DialogButton(dialog, spec.OpenId, spec.OpenText);
    edit = FileNameEdit(dialog, spec.FileNameId);
    if (open == IntPtr.Zero || DialogButton(dialog, spec.CancelId, spec.CancelText) == IntPtr.Zero) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_button_mismatch", false);
    if (edit == IntPtr.Zero) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_edit_not_found", false);
    if (!SetEditText(edit, path)) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_text_mismatch", false);
    // 按下前最後一次確認：還是同一個對話框、同一顆開啟鈕、檔名欄還是這個路徑、沒有跳出的訊息框。
    if (!IsWindow(dialog) || OwnedPopups(spec, line, dialog).Count != 0 || DialogButton(dialog, spec.OpenId, spec.OpenText) != open
        || FileNameEdit(dialog, spec.FileNameId) != edit || !String.Equals(TextOf(edit), path, StringComparison.Ordinal)) {
      throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_text_mismatch", false);
    }
    if (!PostMessageW(open, BmClick, IntPtr.Zero, IntPtr.Zero)) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_button_mismatch", false);
    Stopwatch closeWatch = Stopwatch.StartNew();
    while (IsWindow(dialog)) {
      // 選檔視窗跳出訊息框（例如找不到檔案）：選檔視窗還開著，代表沒有送出。關閉兩者，回失敗。
      if (OwnedPopups(spec, line, dialog).Count != 0) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_open_failed", true);
      if (closeWatch.ElapsedMilliseconds >= dialogTimeoutMs) throw ClosePopupsAndDialog(spec, line, dialog, "uia_file_dialog_stuck", true);
      Thread.Sleep(pollMs);
    }
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["window"] = t.Chat.Window;
    r["beforeCount"] = beforeCount;
    r["beforeLast"] = beforeLast;
    r["beforeTail"] = beforeTail;
    return r;
  }
}
