// F9 通話指令（call_state、call_action；T11.6）；LineUia 的 partial class。結構與操作方式見 F9〈LINE 通話視窗〉。
// - 全部背景操作：Lc 按鈕用 UIA Invoke，QML 視窗用 PostMessage 點 client 座標，不切前景。
// - 1 對 1 來電者用 PrintWindow 截通知，再用 Windows.Media.Ocr 讀名字；截圖與辨識結果只在記憶體，不寫 log、不回傳截圖。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

internal static partial class LineUia {
  internal sealed class CallSpec {
    public string ProcessName, ToastClass, GroupNotiClass, VoiceClass, GroupClass, VideoClass, PreviewClass, AlertClass, ButtonClass, OcrLanguage;
    public int ToastWidth, VideoToastMinHeight, MinButtonSide;
    public int[] AnswerPoint, AnswerVideoPoint, DeclinePoint, NameRegion;
    public HashSet<string> GroupVoiceMarker, GroupVideoMarker, JoinName, StartName, EndName;
    public Regex GroupCountSuffix;
  }

  sealed class CallWindow {
    public IntPtr Hwnd;
    public string ClassName;
    public AutomationElement Element;
    public WindowRect Rect;
  }

  const int CallAnswerWaitMs = 8000, CallJoinWaitMs = 15000, CallCloseWaitMs = 3000, CallStepWaitMs = 3000, CallPollMs = 100;
  const int OcrScale = 3, OcrTimeoutMs = 3000;
  const uint WmCloseMessage = 0x0010;

  // LINE 與 LineCall 程序的可見頂層視窗（UIA ClassName 是白名單的通話視窗之一）。
  static List<CallWindow> CallWindows(CallSpec spec, LineProcess line) {
    var pids = new HashSet<int>(line.ProcessIds);
    foreach (Process p in Process.GetProcessesByName(spec.ProcessName)) using (p) pids.Add(p.Id);
    var wanted = new HashSet<string>(StringComparer.Ordinal) {
      spec.ToastClass, spec.GroupNotiClass, spec.VoiceClass, spec.GroupClass, spec.VideoClass, spec.PreviewClass, spec.AlertClass };
    var found = new List<CallWindow>();
    EnumWindows(delegate (IntPtr w, IntPtr param) {
      if (!IsWindowVisible(w)) return true;
      uint pid;
      if (GetWindowThreadProcessId(w, out pid) == 0 || !pids.Contains((int)pid)) return true;
      try {
        AutomationElement e = AutomationElement.FromHandle(w);
        string cls = e.Current.ClassName ?? "";
        if (!wanted.Contains(cls)) return true;
        WindowRect r;
        if (!GetWindowRect(w, out r)) return true;
        found.Add(new CallWindow { Hwnd = w, ClassName = cls, Element = e, Rect = r });
      } catch (Exception) {
        // 視窗剛關掉。
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static CallWindow FirstOf(List<CallWindow> windows, string cls) {
    return windows.Find(delegate (CallWindow w) { return w.ClassName == cls; });
  }

  static CallSpec RequireCallSpec(Profile profile) {
    if (profile.Call == null) throw new UiaFailure("uia_call_unsupported");
    return profile.Call;
  }

  // ---------------- call_state ----------------
  // 優先順序：通話中視窗 > 1 對 1 來電通知 > 群組通話（通知或聊天清單的「通話已開始」）。
  static Dictionary<string, object> CallState(Profile profile, LineProcess line) {
    CallSpec spec = RequireCallSpec(profile);
    List<CallWindow> windows = CallWindows(spec, line);
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    r["locked"] = SessionLocked();
    CallWindow active = FirstOf(windows, spec.VoiceClass) ?? FirstOf(windows, spec.GroupClass) ?? FirstOf(windows, spec.VideoClass);
    if (active != null) {
      r["phase"] = "active";
      string name = SafeName(active.Element);
      if (active.ClassName == spec.VoiceClass) { r["kind"] = "direct"; r["media"] = "voice"; r["title"] = null; r["camera"] = false; }
      else if (active.ClassName == spec.GroupClass) { r["kind"] = "group"; r["media"] = "voice"; r["title"] = StripCount(spec, name); r["camera"] = false; }
      else { r["kind"] = null; r["media"] = "video"; r["title"] = String.IsNullOrEmpty(name) ? null : name; r["camera"] = null; }
      return r;
    }
    CallWindow toast = FirstOf(windows, spec.ToastClass);
    if (toast != null) {
      r["phase"] = "ringing";
      r["kind"] = "direct";
      r["media"] = toast.Rect.Bottom - toast.Rect.Top >= Scaled(spec, toast, spec.VideoToastMinHeight) ? "video" : "voice";
      r["title"] = (bool)r["locked"] ? null : ToastName(spec, toast);
      r["camera"] = false;
      return r;
    }
    string media;
    int markers;
    string title = GroupCallTitle(spec, profile, line, out media, out markers);
    bool noti = FirstOf(windows, spec.GroupNotiClass) != null;
    if (markers > 0 || noti) {
      r["phase"] = "ringing";
      r["kind"] = "group";
      r["media"] = media ?? "voice";
      r["title"] = markers == 1 ? title : null;
      r["camera"] = false;
      return r;
    }
    r["phase"] = "none";
    return r;
  }

  static string SafeName(AutomationElement e) {
    try { return e.Current.Name ?? ""; } catch (Exception) { return ""; }
  }

  static string StripCount(CallSpec spec, string name) {
    if (String.IsNullOrEmpty(name)) return null;
    string t = spec.GroupCountSuffix.Replace(name, "");
    return t.Length == 0 ? null : t;
  }

  // 依通知實際寬度換算（白名單的座標是寬 ToastWidth 時量的）。
  static int Scaled(CallSpec spec, CallWindow w, int value) {
    int width = w.Rect.Right - w.Rect.Left;
    return width <= 0 ? value : (int)Math.Round(value * (double)width / spec.ToastWidth);
  }

  // 聊天清單裡含「群組語音／視訊通話已開始。」的項目：回傳第一欄（名稱），markers 是項目數。
  // 只讀聊天清單（LcListView 底下的 Button），不讀訊息。名稱含分隔字串時第一欄不是完整名稱，對不到聊天室（不能接）。
  static string GroupCallTitle(CallSpec spec, Profile profile, LineProcess line, out string media, out int markers) {
    media = null;
    markers = 0;
    string title = null;
    foreach (AutomationElement item in ChatListButtons(profile, line)) {
      string name = SafeName(item);
      string m = null;
      foreach (string marker in spec.GroupVoiceMarker) if (name.Contains(marker)) m = "voice";
      foreach (string marker in spec.GroupVideoMarker) if (name.Contains(marker)) m = "video";
      if (m == null) continue;
      markers++;
      media = m;
      int cut = name.IndexOf(profile.Format.Separator, StringComparison.Ordinal);
      title = cut > 0 ? name.Substring(0, cut) : null;
    }
    return title;
  }

  static List<AutomationElement> ChatListButtons(Profile profile, LineProcess line) {
    var result = new List<AutomationElement>();
    List<AutomationElement> mains = TopWindows(line, profile.MainWindowClass);
    if (mains.Count != 1) return result;
    Scene scene;
    try { scene = Observe(line, profile); } catch (UiaFailure) { return result; }
    if (!scene.Main.Nodes.Exists(delegate (Node n) { return profile.ChatsTab.IsMatch(n.Chain); })) return result;
    foreach (Node n in scene.Main.Nodes) if (Matches(profile.ChatListItem, n)) result.Add(n.Element);
    return result;
  }

  // ---------------- 1 對 1 來電者：PrintWindow＋OCR ----------------
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool GetUserObjectInformationW(IntPtr obj, int index, StringBuilder info, int length, out int needed);
  const uint PwRenderFullContent = 2, DesktopReadObjects = 0x0001;
  const int UoiName = 2;

  // 輸入桌面不是 Default（鎖定畫面、UAC 安全桌面）或打不開 → 鎖定中。
  static bool SessionLocked() {
    IntPtr desktop = OpenInputDesktop(0, false, DesktopReadObjects);
    if (desktop == IntPtr.Zero) return true;
    try {
      var name = new StringBuilder(256);
      int needed;
      if (!GetUserObjectInformationW(desktop, UoiName, name, name.Capacity * 2, out needed)) return true;
      return !String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
    } finally {
      CloseDesktop(desktop);
    }
  }

  static string ToastName(CallSpec spec, CallWindow toast) {
    try {
      int width = toast.Rect.Right - toast.Rect.Left, height = toast.Rect.Bottom - toast.Rect.Top;
      if (width <= 0 || height <= 0) return null;
      using (var full = new Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(full)) {
          IntPtr hdc = g.GetHdc();
          bool ok;
          try { ok = PrintWindow(toast.Hwnd, hdc, PwRenderFullContent); } finally { g.ReleaseHdc(hdc); }
          if (!ok) return null;
        }
        var region = new Rectangle(Scaled(spec, toast, spec.NameRegion[0]), Scaled(spec, toast, spec.NameRegion[1]),
          Scaled(spec, toast, spec.NameRegion[2]), Scaled(spec, toast, spec.NameRegion[3]));
        region.Intersect(new Rectangle(0, 0, width, height));
        if (region.Width <= 0 || region.Height <= 0) return null;
        using (var scaled = new Bitmap(region.Width * OcrScale, region.Height * OcrScale, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
          using (Graphics g = Graphics.FromImage(scaled)) {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.DrawImage(full, new Rectangle(0, 0, scaled.Width, scaled.Height), region, GraphicsUnit.Pixel);
          }
          return NormalizeOcrName(Recognize(spec.OcrLanguage, scaled));
        }
      }
    } catch (Exception) {
      return null;
    }
  }

  static string Recognize(string language, Bitmap bitmap) {
    OcrEngine engine = OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language(language));
    if (engine == null) return null;
    BitmapData data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.ReadOnly,
      System.Drawing.Imaging.PixelFormat.Format32bppArgb);
    byte[] bytes;
    try {
      bytes = new byte[data.Stride * bitmap.Height];
      Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
    } finally {
      bitmap.UnlockBits(data);
    }
    var soft = new SoftwareBitmap(BitmapPixelFormat.Bgra8, bitmap.Width, bitmap.Height, BitmapAlphaMode.Premultiplied);
    soft.CopyFromBuffer(bytes.AsBuffer());
    var task = engine.RecognizeAsync(soft).AsTask();
    if (!task.Wait(OcrTimeoutMs)) return null;
    OcrResult result = task.Result;
    return result.Lines.Count == 0 ? null : result.Lines[0].Text;
  }

  // 純函式：OCR 在中日韓字之間插入的空白拿掉（兩邊都不是 ASCII 才拿），頭尾空白去掉；英文單字之間的空白保留。
  internal static string NormalizeOcrName(string text) {
    if (text == null) return null;
    var sb = new StringBuilder(text.Length);
    for (int i = 0; i < text.Length; i++) {
      char c = text[i];
      if (c == ' ' && sb.Length > 0 && sb[sb.Length - 1] > 0x7F) {
        int j = i;
        while (j < text.Length && text[j] == ' ') j++;
        if (j < text.Length && text[j] > 0x7F) { i = j - 1; continue; }
      }
      sb.Append(c);
    }
    string s = sb.ToString().Trim();
    return s.Length == 0 ? null : s;
  }

  // ---------------- call_action ----------------
  // 前景：LINE 自己把通知與通話視窗拉到前景，LineBridge 不還原（還原後 LINE 會再搶回，只多一次閃爍）。
  static Dictionary<string, object> CallAction(Profile profile, LineProcess line, string action, bool measured) {
    CallSpec spec = RequireCallSpec(profile);
    List<CallWindow> windows = CallWindows(spec, line);
    CallWindow active = FirstOf(windows, spec.VoiceClass) ?? FirstOf(windows, spec.GroupClass) ?? FirstOf(windows, spec.VideoClass);
    CallWindow toast = FirstOf(windows, spec.ToastClass);
    Dictionary<string, object> r = Ok();
    r["version"] = line.Version;
    if (action == "set_camera") throw new UiaFailure("uia_call_action_unavailable");
    if (action == "hang_up") {
      if (active == null) throw new UiaFailure("uia_call_not_active");
      HangUp(spec, line, active);
      r["method"] = active.ClassName == spec.VideoClass ? "close_confirm" : "invoke";
      return r;
    }
    if (active != null) throw new UiaFailure("uia_call_not_ringing");
    if (toast != null) {
      // 未量測的版本：通知的邏輯寬度（實際寬度 × 96 ÷ 視窗 DPI）要等於白名單的 toastWidth（差 2 以內），否則不點擊。
      if (!measured) {
        uint dpi = GetDpiForWindow(toast.Hwnd);
        if (dpi == 0) throw new UiaFailure("uia_call_unsupported");
        double logicalWidth = (double)(toast.Rect.Right - toast.Rect.Left) * 96.0 / dpi;
        if (Math.Abs(logicalWidth - spec.ToastWidth) > 2.0) throw new UiaFailure("uia_call_unsupported");
      }
      bool video = toast.Rect.Bottom - toast.Rect.Top >= Scaled(spec, toast, spec.VideoToastMinHeight);
      int[] point = action == "answer" ? (video ? spec.AnswerVideoPoint : spec.AnswerPoint) : spec.DeclinePoint;
      if (!PostClientClick(toast.Hwnd, Scaled(spec, toast, point[0]), Scaled(spec, toast, point[1]))) throw new UiaFailure("uia_call_click_failed");
      if (action == "answer") {
        if (!WaitCall(spec, line, CallAnswerWaitMs, true)) throw new UiaFailure("uia_call_answer_timeout");
      } else if (!WaitGone(toast.Hwnd, CallCloseWaitMs)) {
        throw new UiaFailure("uia_call_decline_timeout");
      }
      r["method"] = "click";
      return r;
    }
    // 群組通話：沒有拒接；加入走聊天室的加入橫條。
    if (action == "decline") { r["method"] = "none"; return r; }
    JoinGroup(spec, profile, line);
    r["method"] = "join";
    return r;
  }

  static bool PostClientClick(IntPtr window, int x, int y) {
    IntPtr lParam = (IntPtr)((y << 16) | (x & 0xFFFF));
    PostMessageW(window, WmMouseMove, IntPtr.Zero, lParam);
    if (!PostMessageW(window, WmLButtonDown, (IntPtr)MkLButton, lParam)) return false;
    Thread.Sleep(BackgroundClickMs);
    PostMessageW(window, WmLButtonUp, IntPtr.Zero, lParam);
    return true;
  }

  static bool WaitGone(IntPtr window, int timeoutMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (IsWindow(window) && IsWindowVisible(window)) {
      if (watch.ElapsedMilliseconds >= timeoutMs) return false;
      Thread.Sleep(CallPollMs);
    }
    return true;
  }

  // 通話中視窗出現（want=true）。
  static bool WaitCall(CallSpec spec, LineProcess line, int timeoutMs, bool want) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      List<CallWindow> w = CallWindows(spec, line);
      bool has = FirstOf(w, spec.VoiceClass) != null || FirstOf(w, spec.GroupClass) != null || FirstOf(w, spec.VideoClass) != null;
      if (has == want) return true;
      if (watch.ElapsedMilliseconds >= timeoutMs) return false;
      Thread.Sleep(CallPollMs);
    }
  }

  // Lc 通話視窗：最下面那顆大按鈕（掛斷）Invoke。視訊（QML）：WM_CLOSE → 確認框「結束通話」／「退出」Invoke。
  static void HangUp(CallSpec spec, LineProcess line, CallWindow active) {
    if (active.ClassName == spec.VideoClass) {
      PostMessageW(active.Hwnd, WmCloseMessage, IntPtr.Zero, IntPtr.Zero);
      AutomationElement end = WaitButton(spec, line, spec.EndName, CallStepWaitMs);
      if (end == null) throw new UiaFailure("uia_call_confirm_not_found");
      InvokeOrFail(end);
    } else {
      AutomationElement button = LowestBigButton(spec, active.Element);
      if (button == null) throw new UiaFailure("uia_call_button_not_found");
      InvokeOrFail(button);
    }
    if (!WaitGone(active.Hwnd, CallCloseWaitMs)) throw new UiaFailure("uia_call_hang_up_timeout");
  }

  static AutomationElement LowestBigButton(CallSpec spec, AutomationElement window) {
    AutomationElement best = null;
    double bestY = Double.MinValue;
    double side = spec.MinButtonSide * DpiScale(window);
    foreach (AutomationElement b in window.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, spec.ButtonClass))) {
      System.Windows.Rect rect;
      try { rect = b.Current.BoundingRectangle; } catch (Exception) { continue; }
      if (rect.IsEmpty || rect.Width < side || rect.Height < side) continue;
      if (rect.Y > bestY) { bestY = rect.Y; best = b; }
    }
    return best;
  }

  // 白名單的按鈕邊長是 100% 縮放時量的：依視窗所在螢幕的縮放換算（讀不到時當 1）。
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  static double DpiScale(AutomationElement window) {
    try {
      uint dpi = GetDpiForWindow(new IntPtr(window.Current.NativeWindowHandle));
      return dpi == 0 ? 1.0 : dpi / 96.0;
    } catch (Exception) {
      return 1.0;
    }
  }

  // LINE、LineCall 的提示視窗（頂層或 owned）裡，Name 在 names 之內的 LcButton。
  static AutomationElement WaitButton(CallSpec spec, LineProcess line, HashSet<string> names, int timeoutMs) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      foreach (CallWindow w in CallWindows(spec, line)) {
        if (w.ClassName != spec.AlertClass) continue;
        AutomationElement b = ButtonNamed(w.Element, spec.ButtonClass, names);
        if (b != null) return b;
      }
      if (watch.ElapsedMilliseconds >= timeoutMs) return null;
      Thread.Sleep(CallPollMs);
    }
  }

  static AutomationElement ButtonNamed(AutomationElement root, string cls, HashSet<string> names) {
    try {
      foreach (AutomationElement b in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, cls))) {
        if (names.Contains(SafeName(b))) return b;
      }
    } catch (Exception) {
      // 視窗剛關掉。
    }
    return null;
  }

  static void InvokeOrFail(AutomationElement e) {
    object pattern;
    if (!e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) throw new UiaFailure("uia_call_button_not_found");
    try { ((InvokePattern)pattern).Invoke(); } catch (Exception) { throw new UiaFailure("uia_call_click_failed"); }
  }

  // 群組加入：聊天清單「通話已開始」那一項背景點開 → 聊天室的「加入」Invoke →
  // 語音：確認框「開始」Invoke；視訊：預覽視窗的「加入」PostMessage 點中心（QML，Invoke 無效）→ 等通話視窗。
  static void JoinGroup(CallSpec spec, Profile profile, LineProcess line) {
    Scene scene = Observe(line, profile);
    RequireChatsTab(profile, scene);
    Node target = null;
    string media = null;
    int count = 0;
    foreach (Node n in scene.Main.Nodes) {
      if (!Matches(profile.ChatListItem, n)) continue;
      string name = LiveName(n);
      string m = null;
      foreach (string marker in spec.GroupVoiceMarker) if (name.Contains(marker)) m = "voice";
      foreach (string marker in spec.GroupVideoMarker) if (name.Contains(marker)) m = "video";
      if (m == null) continue;
      count++;
      target = n;
      media = m;
    }
    if (count == 0) throw new UiaFailure("uia_call_not_ringing");
    if (count > 1) throw new UiaFailure("uia_call_ambiguous");
    IntPtr main = new IntPtr(scene.Main.Nodes[0].Element.Current.NativeWindowHandle);
    if (!BackgroundClickRow(target, main)) throw new UiaFailure("uia_call_click_failed");
    AutomationElement join = null;
    Stopwatch watch = Stopwatch.StartNew();
    while (join == null) {
      join = ButtonNamed(scene.Main.Nodes[0].Element, spec.ButtonClass, spec.JoinName);
      if (join != null) break;
      if (watch.ElapsedMilliseconds >= CallStepWaitMs) throw new UiaFailure("uia_call_join_not_found");
      Thread.Sleep(CallPollMs);
    }
    InvokeOrFail(join);
    if (media == "voice") {
      AutomationElement start = WaitButton(spec, line, spec.StartName, CallStepWaitMs);
      if (start == null) start = ButtonNamed(scene.Main.Nodes[0].Element, spec.ButtonClass, spec.StartName);
      if (start == null) throw new UiaFailure("uia_call_confirm_not_found");
      InvokeOrFail(start);
    } else {
      ClickPreviewJoin(spec, line);
    }
    if (!WaitCall(spec, line, CallJoinWaitMs, true)) throw new UiaFailure("uia_call_answer_timeout");
  }

  static void ClickPreviewJoin(CallSpec spec, LineProcess line) {
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      CallWindow preview = FirstOf(CallWindows(spec, line), spec.PreviewClass);
      if (preview != null) {
        foreach (AutomationElement b in preview.Element.FindAll(TreeScope.Descendants, Condition.TrueCondition)) {
          if (!spec.JoinName.Contains(SafeName(b))) continue;
          System.Windows.Rect rect;
          try { rect = b.Current.BoundingRectangle; } catch (Exception) { continue; }
          if (rect.IsEmpty) continue;
          int x = (int)(rect.X + rect.Width / 2) - preview.Rect.Left, y = (int)(rect.Y + rect.Height / 2) - preview.Rect.Top;
          if (!PostClientClick(preview.Hwnd, x, y)) throw new UiaFailure("uia_call_click_failed");
          return;
        }
      }
      if (watch.ElapsedMilliseconds >= CallStepWaitMs) throw new UiaFailure("uia_call_join_not_found");
      Thread.Sleep(CallPollMs);
    }
  }
}
