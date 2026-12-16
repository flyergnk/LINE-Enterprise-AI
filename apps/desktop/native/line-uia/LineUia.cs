// F3 T5.1：LineUia.exe，用 UI Automation 在官方 LINE 的聊天清單找聊天室、開啟聊天室、讀目前聊天室標題。
// 新寫，不是照搬。參考（唯讀）：
//   D:\LINEJS-research\line-pc-accessibility\tools\uia-write-test.ps1（select 步驟：清單項目 Invoke、確認標題）
//   X:\0000_ArchApp\LineBridge-S\uia-survey\tools\check.ps1（ClassName 鏈的寫法與檢查點比對方式）
//
// 協定：stdin 每行一個 JSON 請求，stdout 每行一個 JSON 回應；stdin 結束時程式結束。
//   請求：{"id"?: 字串或整數, "command": "...", ...參數}
//   回應：{"ok":true, ...} 或 {"ok":false, "code":"uia_<原因>", ...}。不回傳自由文字。
//   不寫 log、不寫 stderr、不寫檔案；聊天室名稱只出現在回給呼叫者的 stdout。
// 指令：
//   version                                      環境檢查：LINE 版本白名單 + 結構檢查點
//   find_chat {title, pollMs?}                   篩選切回「全部」後，聊天清單中第一欄等於 title 的所有候選
//                                                （isGroup 只是清單上有「N人」欄的推測，open_chat 的 chatKind 才是確認）
//   open_chat {index, title, itemName?, timeoutMs?, pollMs?} 篩選切回「全部」、重新列舉、核對候選後 Invoke，再確認目前聊天室標題與 chatKind
//                                                （T5.2：有 itemName 時，該列的 Name 要和它完全相同才 Invoke，綁定開啟前用內容確認過的那一列）
//   open_chat_by_message {title, query, chatType?, timeoutMs?, pollMs?}
//                                                0.1.44：搜尋框背景打 query（目標聊天室獨有的一句訊息），「訊息」區名稱可能是 title 的列剛好一列
//                                                而且名稱確定才背景點開，確認標題；之後只清空主搜尋框，聊天室內的搜尋欄留著
//   current_title                                目前開著的聊天室標題與 chatKind（主視窗與個別視窗 ChatWindow）
//   call_state                                   T11.6：目前的通話（phase、kind、media、title、camera、locked）；1 對 1 來電者用 PrintWindow＋OCR
//   call_action {action}                         T11.6：answer、decline、hang_up、set_camera（背景操作，見 LineUia.Call.cs）
//   read_messages {title, count?, chatType?}     T5.2：標題相符的已開聊天室（剛好一個）訊息清單最後 count 項的 Name
//                                                （F3〈同名聊天室〉：呼叫者用 DB 組出預期 Name 比對；不切篩選、不 Invoke、不送鍵）
//   T5.3（F3〈元件拆分〉，每個指令是一個元件的一步，彼此不互相呼叫；都先做同一個「定位」：標題相符的已開聊天室剛好一個
//   （DecideOpened 的規則），在主視窗時要在「聊天」分頁，它所在的視窗裡標題列剛好一個、輸入框剛好一個而且有 ValuePattern）：
//   check_state {title}                          狀態檢查：輸入框是空的（有草稿就拒絕，不動草稿）；回傳 inputFocused。不改變畫面
//   set_text {title, text, timeoutMs?, pollMs?}  文字輸入：輸入框是空的才 SetValue，等 Value 等於 text；不相等回 uia_text_mismatch
//                                                （內容還是 text 才清空，別的內容不動）
//   send_enter {title, text}                     送出動作：輸入框 Value 等於 text、鍵盤焦點在輸入框（不在就 SetFocus 後等），
//                                                重新定位確認還是同一個視窗與輸入框，才把 VK_RETURN 用 PostMessage 送到該視窗的頂層 hwnd；
//                                                回傳送鍵前訊息清單的項目數與最後一項 Name
//   check_result {title, text, beforeCount, beforeLast, timeoutMs?, pollMs?, settleMs?}
//                                                結果檢查：輪詢輸入框與訊息清單 → sent、failed（時限內 Value 還是 text：清空輸入框，
//                                                等 settleMs 後清單沒有變化才算）、unknown。不重試
//   text 只收一行（不含控制字元）：多行與 Tab 沒有實測。
//   T6.3（F3〈送檔案〉、docs/reference/file-send-experiments.md）：
//   paste_image {title, path, timeoutMs?, pollMs?}  圖片 (a)：輸入框是空的 → 備份剪貼簿 → 放入 CF_DIB + PNG → 輸入框 SetFocus →
//                                                重新定位、確認剪貼簿還是自己放的（sequence、owner）、前景是這個聊天室的視窗 → SendInput Ctrl+V →
//                                                等 Value 變成圖片草稿；出現 AlertWindow 就關閉（不選格式）並失敗 → 還原剪貼簿（sequence 沒變才還原）
//   send_enter {title, media:"image"}            同 send_enter，但要求 Value 等於圖片草稿
//   send_file {title, path, dialogTimeoutMs?, pollMs?} 檔案 (b)：輸入框是空的 → Invoke「傳送檔案」→ 等這個視窗擁有的 #32770 →
//                                                只用 Win32 操作直接子層：核對開啟／取消鈕（class、ctrlId、父視窗、文字）、檔名欄寫入後讀回 →
//                                                BM_CLICK 開啟。任何一項核對失敗就對 #32770 送 WM_CLOSE，不猜；不碰檔案清單
//   send_enter、send_file 另外回傳 beforeTail（訊息清單最後 8 項的 Name）。
//   check_result {title, media:"image"|"file", beforeCount, beforeTail, alertWatchMs?, ...}
//                                                圖片、檔案的結果檢查：輸入框是空的、訊息清單剛好插入一項（可以插在尾端固定的送失敗項目前面），
//                                                而且 alertWatchMs 內沒有 AlertWindow，才是 sent；出現 AlertWindow 就關閉，回 failed（alert:true）；
//                                                關不掉回 unknown（alertOpen:true）
//   這三個指令會改剪貼簿（paste_image，事後還原）、送 Ctrl+V（SendInput，送前確認前景）、按選檔視窗的「開啟」（會送出）。
//   delete_message {title, chatType?, names, own, query?, prevNames?, nextNames?}  F3〈刪除訊息〉：社群訊息從所有成員端刪除（LineUia.Delete.cs）；
//                                                畫面上沒有目標時用聊天室搜尋 query 跳過去（不捲動）
// --pure 模式只跑純函式，不碰 UIA，也不找 LINE 程序（測試用）：check_version、parse_chat_item、match_title、chat_kind、decide_before_open、decide_opened、decide_line、decide_send_result、decide_media_result、decide_input_gate、decide_restore、is_subsequence、decide_delete_match、decide_delete_menu、decide_delete_neighbors、mention_input_value、error_codes
// set_text 的 mentions [{start, end, name}]：F3〈標註〉，把 text 裡的「@名稱」選成 LINE 標註（LineUia.Mention.cs）；check_result 的 inputText：送鍵前輸入框的 Value
// 啟動引數：--whitelist <路徑>（預設為 exe 同目錄的 uia-whitelist.json）、--pure
//
// T5.1 限制（find_chat、open_chat、current_title、read_messages）：不送出、不碰輸入框、不開選單、不切分頁。
// 會寫輸入框的只有 set_text（SetValue）與 check_result（failed 時清空自己填的文字）；會送出的只有 send_enter。唯一的 Invoke 對象是聊天清單項目
// （白名單 chatListItem 選到的 Button），屬於 uia-capabilities.md §0 的 U 類操作。
// 唯一的按鍵是 find_chat／open_chat 前，對聊天清單篩選「全部」鈕 SetFocus 後用 PostMessage 送一次空白鍵到 LINE 主視窗，
// 把篩選切回「全部」（research-filter-group.md A、research-filter-bound.md：篩選狀態讀不出來，綁定元素的方法都不會切換）。
// 送鍵前確認焦點在這顆鈕上，送鍵前後比對輸入框 Value（只比對，不讀出、不寫回）。
// 定位只用 ClassName 鏈與樹狀位置（F3〈元素路徑〉）；Name 只用來比對聊天室名稱，以及比對白名單列出的 LINE 介面固定文字
// （篩選鈕「全部」、標題列通話鈕「撥號／開始通話」）。
// T5.2（F3〈同名聊天室〉）：find_chat 的候選另外回傳清單項目原始 Name（itemName，含預覽），read_messages 回傳訊息項目的 Name。
// 這些文字只寫到回給呼叫者的 stdout，由呼叫者在系統內部和 DB 比對；LineUia 本身不解讀、不保存。
// T9.2：find_chat、open_chat、parse_chat_item 可以帶 chatType（DB 的 direct、group、room、community、thread）：清單 Name 的人數欄與結尾欄
// 照白名單 chatTypes／chatTypeKinds 的種類設定解析（社群「名稱, N, 預覽, 日期, 社群說明」）。沒帶時照 nameFormat；白名單沒有的 chatType 回參數錯誤。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

internal static partial class LineUia {
  // 錯誤代碼清單（ARCHITECTURE〈錯誤代碼〉）。新增代碼時同時加在這裡與 docs/review/evidence/T5.1.md。
  internal static readonly string[] ErrorCodes = new string[] {
    "uia_request_invalid",          // 請求不是 JSON 物件、缺 command、id 型別不對、超過長度上限
    "uia_command_unknown",          // 不認得的指令；--pure 模式下呼叫 UIA 指令，或一般模式下呼叫純函式指令
    "uia_argument_invalid",         // 參數缺少、型別或範圍不對（回應帶 argument）；啟動引數不對
    "uia_whitelist_unreadable",     // 白名單檔讀不到
    "uia_whitelist_invalid",        // 白名單格式不對
    "uia_line_not_running",         // 找不到 LINE 程序
    "uia_line_version_unreadable",  // 讀不到 LINE.exe 的檔案版本
    "uia_line_version_ambiguous",   // 多個 LINE 程序的版本不同（回應帶 versions）
    "uia_main_window_not_found",    // 找不到主視窗（例如縮到系統匣）
    "uia_main_window_ambiguous",    // 同時有多個主視窗
    "uia_main_window_restore_unavailable", // show_main：LINE 程序的映像路徑讀不到或不一致，或該檔案版本不等於白名單版本，或啟動失敗；沒有啟動
    "uia_main_window_restore_timeout",     // show_main：啟動後 15 秒內沒有出現主視窗
    "uia_main_window_restore_new_process", // show_main：出現的主視窗屬於啟動前不存在的程序
    "uia_structure_mismatch",       // 白名單檢查點失敗（回應帶 failed、checkpoints）
    "uia_chat_tab_not_active",      // 不在「聊天」分頁（主視窗沒有 MainChatPanel）
    "uia_filter_not_found",         // 找不到聊天清單篩選「全部」鈕，或不只一個（回應帶 matched）
    "uia_filter_switch_failed",     // 送鍵前焦點不在「全部」鈕（不送鍵）；或送鍵後焦點不在「全部」、主視窗輸入框 Value 改變（帶 draftChanged）
    "uia_chat_not_found",           // 聊天清單沒有同名候選
    "uia_search_unsupported",       // find_chat／open_chat search：這個 LINE 版本的白名單沒有 chatSearch
    "uia_search_box_not_found",     // search：聊天清單搜尋框不是剛好一個（回應帶 matched），或讀不到 Value、矩形
    "uia_search_busy",              // search：搜尋框原本就有字（使用者正在用），不碰
    "uia_search_click_failed",      // search：背景點擊搜尋框或結果列失敗（座標落在視窗外、列不在可見範圍內）
    "uia_search_type_failed",       // search：時限內搜尋框 Value 沒有變成 title（已嘗試清空，回應帶 searchCleared）
    "uia_search_no_result",         // search：時限內沒有出現搜尋結果（第一列不是區標題），或結果一直在變
    "uia_search_incomplete",        // search：聊天區的列數和區標題的數量不同（收合或沒有全部列出；回應帶 expected、listed）
    "uia_search_ambiguous",         // open_chat_by_message：「訊息」區名稱可能是 title 的列不是剛好一列，或那一列名稱不確定（回應帶 matched）
    "uia_background_unavailable",   // 背景模式無法完成找窗或輸入；不退回會切前景的 Invoke／SetValue
    "uia_call_unsupported",         // call_state／call_action：這個 LINE 版本的白名單沒有 call
    "uia_call_not_ringing",         // call_action answer／decline：沒有來電（或已經在通話中）
    "uia_call_not_active",          // call_action hang_up：沒有通話中視窗
    "uia_call_ambiguous",           // call_action answer（群組）：聊天清單不只一項「通話已開始」
    "uia_call_click_failed",        // call_action：背景點擊或 Invoke 失敗
    "uia_call_join_not_found",      // call_action answer（群組）：聊天室沒有出現「加入」，或預覽視窗沒有「加入」
    "uia_call_confirm_not_found",   // call_action：確認框（「開始」、「結束通話」、「退出」）沒有出現
    "uia_call_button_not_found",    // call_action hang_up：通話視窗找不到掛斷鈕
    "uia_call_answer_timeout",      // call_action answer：時限內通話視窗沒有出現
    "uia_call_decline_timeout",     // call_action decline：時限內來電通知沒有消失
    "uia_call_hang_up_timeout",     // call_action hang_up：時限內通話視窗沒有關閉
    "uia_call_action_unavailable",  // call_action set_camera：沒有背景方式
    "uia_candidate_changed",        // open_chat：重新列舉後 index 上已經不是該候選
    "uia_candidate_name_mismatch",  // open_chat：候選的聊天室名稱不確定等於 title（chatName 為 null），不 Invoke
    "uia_open_title_preexisting",   // open_chat：Invoke 前已有標題相符的聊天室開著，無法確認開啟的是候選，不 Invoke（回應帶 window）
    "uia_open_title_unknown",       // open_chat：Invoke 前有已開聊天室的標題讀不到，無法排除它相符，不 Invoke
    "uia_invoke_unavailable",       // 清單項目沒有 InvokePattern
    "uia_invoke_failed",            // Invoke 丟出例外
    "uia_open_title_mismatch",      // Invoke 後，時限內目前聊天室標題沒有變成預期的聊天室
    "uia_open_title_ambiguous",     // Invoke 後，主視窗與個別視窗有超過一個聊天室的標題相符，無法確定是哪一個（回應帶 matched）
    "uia_chat_kind_mismatch",       // 標題是「預期名稱, N人」，但標題列通話鈕顯示是 1:1（名稱本身帶「, N人」的 1:1）
    "uia_chat_not_open",            // 主視窗與個別視窗都沒有開著的聊天室
    "uia_title_not_found",          // 有聊天室，但標題列沒有 Name 非空的按鈕
    "uia_message_chat_not_found",   // read_messages：沒有剛好一個標題相符、而且所有已開聊天室標題都讀得到的聊天室
    "uia_message_list_not_found",   // read_messages、send_enter、check_result：該聊天室找不到訊息清單，或不只一個（回應帶 matched）
    "uia_state_chat_not_found",     // T5.3 定位：沒有剛好一個標題相符、而且所有已開聊天室標題都讀得到的聊天室
    "uia_state_not_chat_tab",       // T5.3 定位：聊天室在主視窗，但主視窗不在「聊天」分頁
    "uia_state_input_not_found",    // T5.3 定位：該視窗的標題列或輸入框不是剛好一個，或輸入框沒有 ValuePattern（回應帶 matched）
    "uia_state_draft_present",      // check_state、set_text：輸入框已有文字（草稿），不動它
    "uia_text_set_failed",          // set_text：SetValue 丟出例外（回應帶 cleared）
    "uia_text_mismatch",            // set_text：時限內輸入框 Value 沒有變成 text；已嘗試清空（回應帶 cleared）
    "uia_send_input_mismatch",      // send_enter：輸入框 Value 不等於 text，不送鍵
    "uia_send_focus_failed",        // send_enter：鍵盤焦點不在輸入框，SetFocus 後也沒有移過去，不送鍵
    "uia_send_window_invalid",      // send_enter：讀不到該視窗的頂層 hwnd，或 hwnd 不屬於 LINE 程序，不送鍵
    "uia_send_target_changed",      // send_enter：等焦點後重新定位，已經不是同一個視窗或同一個輸入框，不送鍵
    "uia_send_post_failed",         // send_enter：PostMessage WM_KEYDOWN 失敗（沒有送出按鍵）
    "uia_user_active",              // set_text、paste_image、open_chat、find_chat（切篩選）：等待上限內使用者一直在操作（鍵盤或滑鼠），沒有碰 LINE
    "uia_user_input",               // set_text、send_enter、paste_image：動作途中偵測到使用者輸入，中止；已清掉這次填的字（回應帶 cleared），沒有送鍵
    "uia_alert_preexisting",        // paste_image、send_file：動作前已經有 LINE 提示視窗（AlertWindow）開著，不動它、不送
    "uia_alert_close_failed",       // paste_image：貼上後跳出的提示視窗關不掉（WindowPattern.Close 後仍在）；沒有送出，視窗留著要使用者處理
    "uia_file_unreadable",          // paste_image、send_file：路徑不是現存的檔案，或讀不到
    "uia_image_unreadable",         // paste_image：檔案不是能解碼的圖片
    "uia_clipboard_busy",           // paste_image：剪貼簿一直被別的程式開著，打不開（沒有改剪貼簿）
    "uia_clipboard_changed",        // paste_image：放入圖片後、按 Ctrl+V 前剪貼簿被別的程式改了，不貼上（不還原，那是別人的新內容）
    "uia_paste_focus_failed",       // paste_image：輸入框拿不到焦點，或前景視窗不是這個聊天室的視窗，不按 Ctrl+V
    "uia_paste_mismatch",           // paste_image：時限內輸入框 Value 沒有變成圖片草稿（回應帶 cleared）
    "uia_paste_alert",              // paste_image：貼上後 LINE 跳出提示視窗（已用 WindowPattern.Close 關閉，不選格式；回應帶 cleared）
    "uia_file_button_not_found",    // send_file：輸入框工具列的「傳送檔案」鈕不是剛好一個，或沒有 InvokePattern
    "uia_file_dialog_preexisting",  // send_file：Invoke 前這個視窗已經有選檔視窗開著，不 Invoke
    "uia_file_dialog_not_found",    // send_file：Invoke 後時限內沒有出現選檔視窗
    "uia_file_dialog_ambiguous",    // send_file：出現超過一個選檔視窗（都送 WM_CLOSE 關閉）
    "uia_file_dialog_mismatch",     // send_file：選檔視窗標題和白名單不同（送 WM_CLOSE 關閉）
    "uia_file_dialog_button_mismatch", // send_file：開啟／取消鈕的 class、ctrlId、父視窗或文字不符（送 WM_CLOSE 關閉，不按任何鈕）
    "uia_file_dialog_edit_not_found",  // send_file：找不到檔名欄（ComboBoxEx32 → ComboBox → Edit，ctrlId 都是 1148；送 WM_CLOSE 關閉）
    "uia_file_dialog_text_mismatch",   // send_file：檔名寫入後讀回不相等（送 WM_CLOSE 關閉）
    "uia_file_dialog_navigate_failed", // send_file：第 1 段切換到檔案所在資料夾沒有完成，或跳出訊息框（都送 WM_CLOSE 關閉；沒有送出）
    "uia_file_dialog_open_failed",  // send_file：按「開啟」後選檔視窗跳出訊息框（例如找不到檔案）而且還開著（都送 WM_CLOSE 關閉；沒有送出）
    "uia_file_dialog_stuck",        // send_file：按「開啟」後時限內選檔視窗沒有關閉、按「開啟」後跳出訊息框但關不掉，或切換資料夾時選檔視窗自己關了（是否送出不確定；關不掉時 cause 帶原本的代碼）
    "uia_file_dialog_close_failed", // send_file：最後一次按「開啟」之前的核對失敗，但 WM_CLOSE 後 2 秒內選檔視窗（或它的訊息框）沒有消失；沒有送出，視窗留著要使用者處理（cause 帶原本的代碼）
    "uia_delete_unsupported",       // delete_message：這個 LINE 版本的白名單沒有 messageDelete
    "uia_delete_message_not_found", // delete_message：畫面上沒有符合的項目，聊天室搜尋也沒有跳到它（或沒有 query）
    "uia_delete_message_ambiguous", // delete_message：訊息清單有超過一個符合的項目
    "uia_delete_neighbor_mismatch", // delete_message：目標上方或下方相鄰的訊息和 DB 對不上
    "uia_delete_not_visible",       // delete_message：目標或訊息清單讀不到位置，或無法整則顯示在清單內
    "uia_delete_click_failed",      // delete_message：右鍵或滾輪的 PostMessage 失敗、座標落在視窗外
    "uia_delete_menu_not_shown",    // delete_message：右鍵後時限內沒有出現選單
    "uia_delete_menu_mismatch",     // delete_message：選單項目和自己／別人的訊息不符，或「刪除」不是剛好一個、Invoke 失敗（已關選單）
    "uia_delete_dialog_mismatch",   // delete_message：刪除範圍對話框沒有出現，或「全員的訊息記錄」不是剛好一個（已關閉；沒有刪除）
    "uia_delete_confirm_mismatch",  // delete_message：確認框沒有出現，或「確定」不是剛好一個（已關閉；沒有刪除）
    "uia_delete_result_unknown",    // delete_message：按「確定」失敗（是否刪除不確定）
    "uia_delete_search_busy",       // delete_message：聊天室搜尋列原本開著，背景點關閉 3 次都沒關掉
    "uia_delete_search_failed",     // delete_message：聊天室搜尋的按鈕、搜尋框找不到，或點了沒打開
    "uia_delete_chat_lost",         // delete_message：重新定位時，時限內找不到標題相符的聊天室（被換掉，或標題一直讀不到）
    "uia_mention_unavailable",      // set_text（mentions）：白名單沒有 mention，或拿不到輸入框位置不能背景輸入；沒有打字
    "uia_mention_not_found",        // set_text（mentions）：時限內名單沒有出現，或 Name 符合的項目不是剛好一個；已清掉自己打的字（回應帶 cleared）
    "uia_mention_select_failed",    // set_text（mentions）：選了之後輸入框沒有出現標註，或刪自動空白失敗；已清掉自己打的字（回應帶 cleared）
    "uia_element_unavailable",      // 讀取途中元素消失（畫面變動）
    "uia_internal"                  // 未預期的例外
  };

  const int MaxRequestChars = 65536;
  const int MaxIdChars = 200;
  const int MaxNameChars = 1000;
  const int MaxListIndex = 100000;
  const int MaxMessageCount = 200;
  const int MaxTextChars = 10000;  // LINE 一則文字訊息的上限
  const int MaxPathChars = 1024;   // T6.3：檔案路徑長度上限
  const int MaxSearchQueryChars = 20;  // open_chat_by_message 的 query：LINE 聊天清單搜尋框最多收 20 字（0.1.44 測試電腦實測）
  const long MaxImageBytes = 20L * 1024 * 1024;  // T6.3：圖片上限（同 LINEJS SEND_IMAGE_MAX_BYTES；呼叫者已先檢查，這裡再擋一次）
  const int FocusWaitMs = 500;   // SetFocus 後等「全部」拿到鍵盤焦點的上限
  const int FocusPollMs = 25;
  static readonly string[] SupportedPatterns = new string[] { "InvokePattern", "WindowPattern", "SelectionPattern" };
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

  internal sealed class UiaFailure : Exception {
    public readonly string Code;
    public readonly Dictionary<string, object> Extra = new Dictionary<string, object>();
    public UiaFailure(string code) : base(code) { Code = code; }
    public UiaFailure With(string key, object value) { Extra[key] = value; return this; }
  }

  // ---------------- 白名單 ----------------

  internal sealed class Selector {
    public Regex Chain;
    public string ControlType;
    public int SameClassIndex = -1;
    public Regex PathRegex;
  }

  internal sealed class Checkpoint {
    public string Id;
    public string Window;        // "main" 或 "chat"
    public Regex AppliesIf;      // null = 一律檢查；否則視窗裡有節點的鏈符合才檢查
    public Selector Select;
    public int Count = -1;
    public int MinCount = -1;
    public string ControlType;
    public string[] Patterns = new string[0];
    public bool NameNonEmpty;
  }

  internal sealed class NameFormat {
    public string Separator;
    public Regex UnreadCount;    // 第 1 組是數字
    public Regex MemberCount;    // 第 1 組是數字，例如 ^(\d+)人$
    public Regex TimeLabel;      // T5.3：訊息項目 Name 的時間欄（自己傳的訊息「內容, 時間[, 已讀]」）
    public Regex ReadLabel;      // T5.3：訊息項目 Name 的已讀欄
    public Regex SplitDateLabel; // T8.2：含分隔字串的日期欄（英文「December 8, 2026」）；沒有設定時為 null
    public Regex DateSeparator;  // 訊息清單的日期分隔項目 Name（跨日後第一則訊息前 LINE 會先插入，例如「2026年12月9日」）；沒有設定時為 null
  }

  /// <summary>
  /// T9.2 依聊天室種類（個人、群組、社群）不同的聊天清單 Name 格式（白名單 chatTypeKinds；實測 uia-chat-types.md §1）。
  /// 呼叫者傳入 DB 的 chatType，經白名單 chatTypes 對應到種類；沒有傳時用 nameFormat 的格式（T9.2 之前的行為）。
  /// </summary>
  internal sealed class ChatTypeKind {
    public Regex ListMemberCount;    // 人數欄（第 1 組是數字）；這個種類沒有人數欄時為 null（解析時仍用 nameFormat 辨認其他聊天室的「N人」）
    public int ListTrailingFields;   // 日期欄之後多出的欄數（社群的說明）
    public bool ListMemberFirst;     // 人數欄只在名稱後面第一欄或未讀數後面（社群：人數和未讀數同格式，不往後找）
    public bool TitleNoCallButton;   // 標題列沒有通話鈕（社群）：開啟後 chatKind 是 unknown 時當作 group
  }

  // 每個 LineUia 程序只處理一個請求；輸入框定位沿用該請求已核對的聊天室種類。
  // 社群／分串沒有通話鈕，標題的 UIA kind 會是 unknown。
  static bool InputTitleNoCallButton;

  internal sealed class Profile {
    public string Version;
    public string MainWindowClass;
    public string ChatWindowClass;
    public Regex ChatsTab;
    public Selector ChatListItem;
    public Selector ChatTitleBar;
    public string ChatTitleButtonClass;
    public Selector FilterButton;     // 聊天清單篩選鈕（全部／好友／群組）
    public HashSet<string> FilterAllName;  // 「全部」鈕的 Name（LINE 介面固定文字；T8.2 各語言的 Name，符合任一個即可）
    public Selector DraftInput;       // 輸入框（只在切篩選前後比對 Value 是否改變）
    public Selector InputBox;         // T5.3：主視窗或個別視窗的輸入框（AutoSuggestTextArea），文字輸入、送出動作、結果檢查用
    public string ChatKindClass;      // 標題列通話鈕的 ClassName
    public HashSet<string> ChatKindOneToOne;   // 1:1 的通話鈕 Name（T8.2 各語言）
    public HashSet<string> ChatKindGroup;      // 群組的通話鈕 Name（T8.2 各語言；和 1:1 不能有相同的 Name）
    public Selector MessageList;      // 聊天室的訊息清單（LcListView）
    public Selector MessageItem;      // 訊息清單的項目（Text，資訊全部在 Name）
    public NameFormat Format;
    public Dictionary<string, ChatTypeKind> ChatTypes;  // T9.2：DB chatType → 種類的格式（白名單 chatTypes、chatTypeKinds）
    public Selector SendFileButton;   // T6.3：輸入框工具列「傳送檔案」鈕（LcButton，同類第 0 個）
    public HashSet<string> SendFileName;  // 「傳送檔案」鈕的 Name（LINE 介面固定文字；T8.2 各語言）
    public Selector AlertWindow;      // T6.3：LINE 的提示視窗（貼上格式詢問、檔案超過上限、格式不支援），owned window
    public string ImageDraftValue;    // T6.3：圖片貼進輸入框後的 Value（U+FFFC + \n）
    public InputMenuSpec InputMenu;   // 0.1.48：輸入框右鍵選單（背景貼上）；白名單沒有時為 null，只用 Ctrl+V
    public CallSpec Call;             // T11.6：通話視窗（F9〈LINE 通話視窗〉）；白名單沒有時為 null，call_state／call_action 回 uia_call_unsupported
    public FileDialogSpec FileDialog; // T6.3：選檔視窗（Win32）
    public ChatSearchSpec ChatSearch; // 0.1.40：聊天清單搜尋框（白名單沒有時為 null，find_chat/open_chat 的 search 回 uia_search_unsupported）
    public DeleteSpec MessageDelete;  // F3〈刪除訊息〉：社群從所有成員端刪除；白名單沒有時為 null，delete_message 回 uia_delete_unsupported
    public MentionSpec Mention;       // F3〈標註〉：輸入框上方的標註名單；白名單沒有時為 null，set_text 的 mentions 回 uia_mention_unavailable
    public List<Checkpoint> Checkpoints = new List<Checkpoint>();
  }

  // 聊天清單搜尋（research-chatlist-search.md）：搜尋框、結果區標題「<區名>, <數量><sectionSuffix>」、聊天區的區名。
  internal sealed class ChatSearchSpec {
    public Selector Box;
    public HashSet<string> ChatsSection;
    public HashSet<string> MessagesSection;  // 0.1.44：「訊息」區的區名（open_chat_by_message）；白名單沒有時為 null
    public HashSet<string> SectionSuffix;
  }

  // 輸入框右鍵選單：頂層視窗的 UIA ClassName、項目的 ClassName、「貼上」項目的 Name（各語言）。
  internal sealed class InputMenuSpec {
    public string MenuClass;
    public string ItemClass;
    public HashSet<string> PasteName;
  }

  internal sealed class FileDialogSpec {
    public string ClassName;    // #32770
    public string Title;        // 視窗標題
    public int OpenId, CancelId, FileNameId;
    public string OpenText, CancelText;  // 按鈕文字（完整相等）
  }

  internal sealed class Whitelist {
    public string ProcessName;
    public SortedDictionary<string, Profile> Versions = new SortedDictionary<string, Profile>(StringComparer.Ordinal);

    public static Whitelist Load(string path) {
      string text;
      try { text = File.ReadAllText(path, Encoding.UTF8); }
      catch (Exception) { throw new UiaFailure("uia_whitelist_unreadable"); }
      try { return Parse(text); }
      catch (UiaFailure) { throw; }
      catch (Exception) { throw new UiaFailure("uia_whitelist_invalid"); }
    }

    static Whitelist Parse(string text) {
      Dictionary<string, object> root = Json.DeserializeObject(text) as Dictionary<string, object>;
      if (root == null) throw Invalid();
      object schema;
      if (!root.TryGetValue("schema", out schema) || !(schema is int) || (int)schema != 1) throw Invalid();
      var list = new Whitelist();
      list.ProcessName = Str(root, "processName");
      Dictionary<string, object> versions = Obj(root, "versions");
      if (versions.Count == 0) throw Invalid();
      foreach (KeyValuePair<string, object> entry in versions) {
        Dictionary<string, object> v = entry.Value as Dictionary<string, object>;
        if (v == null || entry.Key.Trim().Length == 0) throw Invalid();
        var p = new Profile();
        p.Version = entry.Key;
        p.MainWindowClass = Str(v, "mainWindowClass");
        p.ChatWindowClass = Str(v, "chatWindowClass");
        p.ChatsTab = Rx(Str(v, "chatsTab"));
        p.ChatListItem = Sel(Obj(v, "chatListItem"));
        p.ChatTitleBar = Sel(Obj(v, "chatTitleBar"));
        p.ChatTitleButtonClass = Str(v, "chatTitleButtonClass");
        p.FilterButton = Sel(Obj(v, "filterButton"));
        p.FilterAllName = Names(v, "filterAllName");
        p.DraftInput = Sel(Obj(v, "draftInput"));
        p.InputBox = Sel(Obj(v, "inputBox"));
        Dictionary<string, object> kind = Obj(v, "chatKind");
        p.ChatKindClass = Str(kind, "class");
        p.ChatKindOneToOne = Names(kind, "oneToOne");
        p.ChatKindGroup = Names(kind, "group");
        if (p.ChatKindOneToOne.Overlaps(p.ChatKindGroup)) throw Invalid();
        p.MessageList = Sel(Obj(v, "messageList"));
        p.MessageItem = Sel(Obj(v, "messageItem"));
        Dictionary<string, object> f = Obj(v, "nameFormat");
        p.Format = new NameFormat();
        p.Format.Separator = Str(f, "separator");
        p.Format.UnreadCount = CountRx(Str(f, "unreadCount"));
        p.Format.MemberCount = CountRx(Str(f, "memberCount"));
        p.Format.TimeLabel = Rx(Str(f, "timeLabel"));
        p.Format.ReadLabel = Rx(Str(f, "readLabel"));
        string splitDate = OptStr(f, "splitDateLabel");
        p.Format.SplitDateLabel = splitDate == null ? null : Rx(splitDate);
        string dateSeparator = OptStr(f, "dateSeparator");
        p.Format.DateSeparator = dateSeparator == null ? null : Rx(dateSeparator);
        p.ChatTypes = ChatTypeKinds(v);
        p.SendFileButton = Sel(Obj(v, "sendFileButton"));
        p.SendFileName = Names(v, "sendFileName");
        p.AlertWindow = Sel(Obj(v, "alertWindow"));
        p.ImageDraftValue = Str(v, "imageDraftValue");
        if (v.ContainsKey("inputMenu")) {
          Dictionary<string, object> im = Obj(v, "inputMenu");
          p.InputMenu = new InputMenuSpec();
          p.InputMenu.MenuClass = Str(im, "class");
          p.InputMenu.ItemClass = Str(im, "itemClass");
          p.InputMenu.PasteName = Names(im, "paste");
        }
        Dictionary<string, object> fd = Obj(v, "fileDialog");
        p.FileDialog = new FileDialogSpec();
        p.FileDialog.ClassName = Str(fd, "class");
        p.FileDialog.Title = Str(fd, "title");
        p.FileDialog.OpenId = OptInt(fd, "openId");
        p.FileDialog.CancelId = OptInt(fd, "cancelId");
        p.FileDialog.FileNameId = OptInt(fd, "fileNameId");
        if (p.FileDialog.OpenId <= 0 || p.FileDialog.CancelId <= 0 || p.FileDialog.FileNameId <= 0 || p.FileDialog.OpenId == p.FileDialog.CancelId) throw Invalid();
        p.FileDialog.OpenText = Str(fd, "openText");
        p.FileDialog.CancelText = Str(fd, "cancelText");
        object search;
        if (v.TryGetValue("chatSearch", out search)) {
          Dictionary<string, object> cs = search as Dictionary<string, object>;
          if (cs == null) throw Invalid();
          p.ChatSearch = new ChatSearchSpec();
          p.ChatSearch.Box = Sel(Obj(cs, "box"));
          p.ChatSearch.ChatsSection = Names(cs, "chatsSection");
          if (cs.ContainsKey("messagesSection")) p.ChatSearch.MessagesSection = Names(cs, "messagesSection");
          p.ChatSearch.SectionSuffix = Names(cs, "sectionSuffix");
        }
        if (v.ContainsKey("call")) p.Call = ParseCallSpec(Obj(v, "call"));
        if (v.ContainsKey("messageDelete")) p.MessageDelete = ParseDeleteSpec(Obj(v, "messageDelete"));
        if (v.ContainsKey("mention")) {
          Dictionary<string, object> mention = Obj(v, "mention");
          p.Mention = new MentionSpec { List = Sel(Obj(mention, "list")), Item = Sel(Obj(mention, "item")) };
        }
        object[] checkpoints = Arr(v, "checkpoints");
        if (checkpoints.Length == 0) throw Invalid();
        foreach (object item in checkpoints) {
          Dictionary<string, object> c = item as Dictionary<string, object>;
          if (c == null) throw Invalid();
          var cp = new Checkpoint();
          cp.Id = Str(c, "id");
          cp.Window = Str(c, "window");
          if (cp.Window != "main" && cp.Window != "chat") throw Invalid();
          object applies;
          if (c.TryGetValue("appliesIf", out applies) && applies != null) {
            string s = applies as string;
            if (String.IsNullOrEmpty(s)) throw Invalid();
            cp.AppliesIf = Rx(s);
          }
          cp.Select = Sel(Obj(c, "select"));
          Dictionary<string, object> e = Obj(c, "expect");
          cp.Count = OptInt(e, "count");
          cp.MinCount = OptInt(e, "minCount");
          if (cp.Count < 0 && cp.MinCount < 0) throw Invalid();
          cp.ControlType = OptStr(e, "controlType");
          object patterns;
          if (e.TryGetValue("patternsInclude", out patterns)) {
            object[] arr = patterns as object[];
            if (arr == null) throw Invalid();
            cp.Patterns = new string[arr.Length];
            for (int i = 0; i < arr.Length; i++) {
              string name = arr[i] as string;
              if (name == null || Array.IndexOf(SupportedPatterns, name) < 0) throw Invalid();
              cp.Patterns[i] = name;
            }
          }
          object nameNonEmpty;
          if (e.TryGetValue("nameNonEmpty", out nameNonEmpty)) {
            if (!(nameNonEmpty is bool)) throw Invalid();
            cp.NameNonEmpty = (bool)nameNonEmpty;
          }
          p.Checkpoints.Add(cp);
        }
        list.Versions[p.Version] = p;
      }
      return list;
    }

    /// <summary>
    /// T9.2 chatTypes（DB chatType → 種類名稱）與 chatTypeKinds（種類名稱 → listMemberCount、listTrailingFields）。
    /// 兩個都不能是空的；chatTypes 對應到的種類都要在 chatTypeKinds 裡。listMemberCount 是 null 表示沒有人數欄。
    /// listMemberFirst（可省略，預設 false）：人數欄只在名稱或未讀數後面，要有 listMemberCount。
    /// titleNoCallButton（可省略，預設 false）：聊天室標題列沒有通話鈕（社群），開啟後 chatKind 讀成 unknown 時當作 group。
    /// </summary>
    static Dictionary<string, ChatTypeKind> ChatTypeKinds(Dictionary<string, object> v) {
      Dictionary<string, object> types = Obj(v, "chatTypes");
      Dictionary<string, object> kinds = Obj(v, "chatTypeKinds");
      if (types.Count == 0 || kinds.Count == 0) throw Invalid();
      var parsed = new Dictionary<string, ChatTypeKind>(StringComparer.Ordinal);
      foreach (KeyValuePair<string, object> entry in kinds) {
        Dictionary<string, object> k = entry.Value as Dictionary<string, object>;
        if (k == null || entry.Key.Length == 0) throw Invalid();
        var kind = new ChatTypeKind();
        string member = OptStr(k, "listMemberCount");
        kind.ListMemberCount = member == null ? null : CountRx(member);
        kind.ListTrailingFields = OptInt(k, "listTrailingFields");
        if (kind.ListTrailingFields < 0) throw Invalid();
        object memberFirst;
        if (k.TryGetValue("listMemberFirst", out memberFirst)) {
          if (!(memberFirst is bool)) throw Invalid();
          kind.ListMemberFirst = (bool)memberFirst;
        }
        if (kind.ListMemberFirst && kind.ListMemberCount == null) throw Invalid();
        object noCall;
        if (k.TryGetValue("titleNoCallButton", out noCall)) {
          if (!(noCall is bool)) throw Invalid();
          kind.TitleNoCallButton = (bool)noCall;
        }
        parsed[entry.Key] = kind;
      }
      var result = new Dictionary<string, ChatTypeKind>(StringComparer.Ordinal);
      foreach (KeyValuePair<string, object> entry in types) {
        string kindName = entry.Value as string;
        ChatTypeKind kind;
        if (entry.Key.Length == 0 || kindName == null || !parsed.TryGetValue(kindName, out kind)) throw Invalid();
        result[entry.Key] = kind;
      }
      return result;
    }

    static UiaFailure Invalid() { return new UiaFailure("uia_whitelist_invalid"); }
    static string Str(Dictionary<string, object> d, string key) {
      object v; string s;
      if (!d.TryGetValue(key, out v) || (s = v as string) == null || s.Length == 0) throw Invalid();
      return s;
    }
    static string OptStr(Dictionary<string, object> d, string key) {
      object v;
      if (!d.TryGetValue(key, out v) || v == null) return null;
      string s = v as string;
      if (String.IsNullOrEmpty(s)) throw Invalid();
      return s;
    }
    /// <summary>
    /// T8.2 LINE 介面固定文字的 Name：一個字串，或各語言的字串陣列（F7〈和 F3 的關係〉；官方 LINE 的介面語言不同時 Name 不同）。
    /// 每個都要是非空字串、陣列不能是空的；比對時完整相等（Ordinal）。
    /// </summary>
    static HashSet<string> Names(Dictionary<string, object> d, string key) {
      object v;
      if (!d.TryGetValue(key, out v)) throw Invalid();
      var set = new HashSet<string>(StringComparer.Ordinal);
      string single = v as string;
      if (single != null) {
        if (single.Length == 0) throw Invalid();
        set.Add(single);
        return set;
      }
      object[] items = v as object[];
      if (items == null || items.Length == 0) throw Invalid();
      foreach (object item in items) {
        string s = item as string;
        if (s == null || s.Length == 0) throw Invalid();
        set.Add(s);
      }
      return set;
    }
    static int OptInt(Dictionary<string, object> d, string key) {
      object v;
      if (!d.TryGetValue(key, out v) || v == null) return -1;
      if (!(v is int) || (int)v < 0) throw Invalid();
      return (int)v;
    }
    static Dictionary<string, object> Obj(Dictionary<string, object> d, string key) {
      object v; Dictionary<string, object> o;
      if (!d.TryGetValue(key, out v) || (o = v as Dictionary<string, object>) == null) throw Invalid();
      return o;
    }
    static object[] Arr(Dictionary<string, object> d, string key) {
      object v; object[] a;
      if (!d.TryGetValue(key, out v) || (a = v as object[]) == null) throw Invalid();
      return a;
    }
    // 非負整數陣列，長度固定。
    static int[] Ints(Dictionary<string, object> d, string key, int length) {
      object[] a = Arr(d, key);
      if (a.Length != length) throw Invalid();
      var r = new int[length];
      for (int i = 0; i < length; i++) {
        if (!(a[i] is int) || (int)a[i] < 0) throw Invalid();
        r[i] = (int)a[i];
      }
      return r;
    }
    // F3〈刪除訊息〉白名單 messageDelete。
    static DeleteSpec ParseDeleteSpec(Dictionary<string, object> d) {
      var s = new DeleteSpec();
      s.MenuClass = Str(d, "menuClass");
      s.MenuItemClass = Str(d, "menuItemClass");
      s.DeleteName = Names(d, "delete");
      s.UnsendName = Names(d, "unsend");
      s.ReportName = Names(d, "report");
      s.DialogClass = Str(d, "dialogClass");
      s.ButtonClass = Str(d, "buttonClass");
      s.AllMembersName = Names(d, "allMembers");
      s.AlertTextClass = Str(d, "alertTextClass");
      s.AlertTextContains = Names(d, "alertTextContains");
      s.ConfirmName = Names(d, "confirm");
      s.SearchPanelClass = Str(d, "searchPanelClass");
      s.SearchButtonName = Names(d, "searchButton");
      s.SearchBoxClass = Str(d, "searchBoxClass");
      s.SearchCloseName = Names(d, "searchClose");
      s.SearchNextName = Names(d, "searchNext");
      s.SearchCounterClass = Str(d, "searchCounterClass");
      s.SearchCounter = Rx(Str(d, "searchCounter"));
      if (s.DeleteName.Overlaps(s.UnsendName) || s.DeleteName.Overlaps(s.ReportName) || s.UnsendName.Overlaps(s.ReportName)) throw Invalid();
      return s;
    }

    static CallSpec ParseCallSpec(Dictionary<string, object> c) {
      var s = new CallSpec();
      s.ProcessName = Str(c, "processName");
      s.ToastClass = Str(c, "toastClass");
      s.GroupNotiClass = Str(c, "groupNotiClass");
      s.VoiceClass = Str(c, "voiceClass");
      s.GroupClass = Str(c, "groupClass");
      s.VideoClass = Str(c, "videoClass");
      s.PreviewClass = Str(c, "previewClass");
      s.AlertClass = Str(c, "alertClass");
      s.ButtonClass = Str(c, "buttonClass");
      s.ToastWidth = OptInt(c, "toastWidth");
      s.VideoToastMinHeight = OptInt(c, "videoToastMinHeight");
      s.MinButtonSide = OptInt(c, "minButtonSide");
      if (s.ToastWidth <= 0 || s.VideoToastMinHeight <= 0 || s.MinButtonSide <= 0) throw Invalid();
      s.AnswerPoint = Ints(c, "answerPoint", 2);
      s.AnswerVideoPoint = Ints(c, "answerVideoPoint", 2);
      s.DeclinePoint = Ints(c, "declinePoint", 2);
      s.NameRegion = Ints(c, "nameRegion", 4);
      s.OcrLanguage = Str(c, "ocrLanguage");
      s.GroupVoiceMarker = Names(c, "groupVoiceMarker");
      s.GroupVideoMarker = Names(c, "groupVideoMarker");
      s.JoinName = Names(c, "joinName");
      s.StartName = Names(c, "startName");
      s.EndName = Names(c, "endName");
      s.GroupCountSuffix = Rx(Str(c, "groupCountSuffix"));
      return s;
    }
    static Regex Rx(string pattern) {
      return new Regex(pattern, RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
    }
    static Regex CountRx(string pattern) {
      Regex r = Rx(pattern);
      if (r.GetGroupNumbers().Length < 2) throw Invalid();
      return r;
    }
    static Selector Sel(Dictionary<string, object> d) {
      var s = new Selector();
      s.Chain = Rx(Str(d, "chain"));
      s.ControlType = OptStr(d, "controlType");
      s.SameClassIndex = OptInt(d, "sameClassIndex");
      string path = OptStr(d, "pathRegex");
      if (path != null) s.PathRegex = Rx(path);
      return s;
    }
  }

  // ---------------- 純函式（--pure 模式與 UIA 指令共用） ----------------

  // 最近一次挑選的設定版本與是否已量測；Handle 每個請求開頭清掉，回應帶 version 時加上 profileVersion、measured。
  [ThreadStatic] static string selectedProfileVersion;
  [ThreadStatic] static bool selectedMeasured;

  /// <summary>
  /// 版本只用來挑選設定：完全相同 → 該版（measured=true）；否則比它舊的已量測版本中最新的一版，沒有更舊的就用最舊的一版（measured=false）。
  /// 版本以四段數字逐段比較；讀不到四段數字時用最舊的一版。不因版本拒絕。
  /// </summary>
  internal static Profile SelectProfile(Whitelist list, string version, out bool measured) {
    Profile p;
    if (version != null && list.Versions.TryGetValue(version, out p)) {
      measured = true;
      selectedProfileVersion = p.Version;
      selectedMeasured = true;
      return p;
    }
    long[] target = ParseVersionParts(version);
    Profile lower = null, oldest = null;
    long[] lowerParts = null, oldestParts = null;
    foreach (Profile candidate in list.Versions.Values) {
      long[] parts = ParseVersionParts(candidate.Version);
      if (parts == null) continue;
      if (oldest == null || CompareVersionParts(parts, oldestParts) < 0) { oldest = candidate; oldestParts = parts; }
      if (target != null && CompareVersionParts(parts, target) < 0 && (lower == null || CompareVersionParts(parts, lowerParts) > 0)) {
        lower = candidate;
        lowerParts = parts;
      }
    }
    Profile chosen = lower ?? oldest;
    if (chosen == null) throw new UiaFailure("uia_whitelist_invalid");
    measured = false;
    selectedProfileVersion = chosen.Version;
    selectedMeasured = false;
    return chosen;
  }

  internal static Profile RequireProfile(Whitelist list, string version) {
    bool measured;
    return SelectProfile(list, version, out measured);
  }

  static long[] ParseVersionParts(string version) {
    if (version == null) return null;
    string[] pieces = version.Split('.');
    if (pieces.Length != 4) return null;
    var parts = new long[4];
    for (int i = 0; i < 4; i++) {
      if (!long.TryParse(pieces[i], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out parts[i])) return null;
    }
    return parts;
  }

  static int CompareVersionParts(long[] a, long[] b) {
    for (int i = 0; i < 4; i++) {
      if (a[i] != b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  }

  static void StampProfile(Dictionary<string, object> r) {
    if (selectedProfileVersion == null || !r.ContainsKey("version")) return;
    r["profileVersion"] = selectedProfileVersion;
    r["measured"] = selectedMeasured;
  }

  // ---------------- 請求與回應 ----------------

  static int Main(string[] args) {
    var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    writer.AutoFlush = true;
    writer.NewLine = "\n";
    bool pure = false;
    string whitelistPath = null;
    for (int i = 0; i < args.Length; i++) {
      if (args[i] == "--pure") pure = true;
      else if (args[i] == "--whitelist" && i + 1 < args.Length && whitelistPath == null) whitelistPath = args[++i];
      else {
        writer.WriteLine(Json.Serialize(Fail("uia_argument_invalid")));
        return 2;
      }
    }
    // 背景點擊要把 UIA 的螢幕座標換成 client 座標，兩者都要用實體像素（2026-12-09 測試電腦背景輸入實驗同樣先呼叫）。
    if (!pure) SetProcessDPIAware();
    if (whitelistPath == null) whitelistPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "uia-whitelist.json");
    Whitelist whitelist = null;
    string whitelistError = null;
    try { whitelist = Whitelist.Load(whitelistPath); } catch (UiaFailure f) { whitelistError = f.Code; }

    var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    string line;
    while ((line = reader.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      writer.WriteLine(Json.Serialize(Handle(line, pure, whitelist, whitelistError)));
    }
    return 0;
  }

  internal static Dictionary<string, object> Handle(string line, bool pure, Whitelist whitelist, string whitelistError) {
    object id = null;
    selectedProfileVersion = null;
    selectedMeasured = false;
    try {
      if (line.Length > MaxRequestChars) throw new UiaFailure("uia_request_invalid");
      Dictionary<string, object> request;
      try { request = Json.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { request = null; }
      if (request == null) throw new UiaFailure("uia_request_invalid");
      object rawId;
      if (request.TryGetValue("id", out rawId)) {
        string s = rawId as string;
        if ((s != null && s.Length <= MaxIdChars) || rawId is int || rawId is long) id = rawId;
        else throw new UiaFailure("uia_request_invalid");
      }
      object rawCommand;
      string command = request.TryGetValue("command", out rawCommand) ? rawCommand as string : null;
      if (String.IsNullOrEmpty(command)) throw new UiaFailure("uia_request_invalid");
      Dictionary<string, object> result = pure
        ? RunPure(command, request, whitelist, whitelistError)
        : RunLine(command, request, whitelist, whitelistError);
      StampProfile(result);
      return WithId(result, id);
    } catch (UiaFailure f) {
      Dictionary<string, object> r = Fail(f.Code);
      foreach (KeyValuePair<string, object> e in f.Extra) r[e.Key] = e.Value;
      StampProfile(r);
      return WithId(r, id);
    } catch (ElementNotAvailableException) {
      return WithId(Fail("uia_element_unavailable"), id);
    } catch (Exception) {
      return WithId(Fail("uia_internal"), id);
    }
  }

  static Dictionary<string, object> RunPure(string command, Dictionary<string, object> request, Whitelist whitelist, string whitelistError) {
    if (command == "error_codes") {
      Dictionary<string, object> codes = Ok();
      codes["codes"] = ErrorCodes;
      return codes;
    }
    if (command == "decide_line") {
      // versions：每個 LINE 程序讀到的版本字串，讀不到的寫 null。
      object raw;
      object[] items = request.TryGetValue("versions", out raw) ? raw as object[] : null;
      if (items == null || items.Length > 64) throw new UiaFailure("uia_argument_invalid").With("argument", "versions");
      var perProcess = new List<string>();
      foreach (object item in items) {
        if (item != null && !(item is string)) throw new UiaFailure("uia_argument_invalid").With("argument", "versions");
        perProcess.Add(item as string);
      }
      Dictionary<string, object> decided = Ok();
      decided["version"] = DecideLineVersion(perProcess);
      return decided;
    }
    if (command == "decide_opened" || command == "decide_before_open") {
      // opened：每個已開聊天室 [{match:"exact"|"group_suffix"|"none"|"unknown", chatKind:"one_to_one"|"group"|"unknown"}]
      object rawOpened;
      object[] opened = request.TryGetValue("opened", out rawOpened) ? rawOpened as object[] : null;
      if (opened == null || opened.Length > 64) throw new UiaFailure("uia_argument_invalid").With("argument", "opened");
      var matches = new List<string>();
      var kinds = new List<string>();
      foreach (object o in opened) {
        Dictionary<string, object> d = o as Dictionary<string, object>;
        object m, k;
        string ms = d != null && d.TryGetValue("match", out m) ? m as string : null;
        string ks = d != null && d.TryGetValue("chatKind", out k) ? k as string : null;
        if ((ms != "exact" && ms != "group_suffix" && ms != "none" && ms != "unknown") || (ks != "one_to_one" && ks != "group" && ks != "unknown")) throw new UiaFailure("uia_argument_invalid").With("argument", "opened");
        matches.Add(ms);
        kinds.Add(ks);
      }
      Dictionary<string, object> decided = Ok();
      int chosen = command == "decide_opened" ? DecideOpened(matches, kinds) : DecideBeforeOpen(matches);
      decided[command == "decide_opened" ? "chosen" : "preexisting"] = chosen >= 0 ? (object)chosen : null;
      return decided;
    }
    if (command == "decide_input_gate") {
      // 不打擾使用者：now、lastInput、baseline 是 GetTickCount 的 32 位元 tick（會繞回）。
      uint now = (uint)RequireLong(request, "now", 0, UInt32.MaxValue);
      uint lastInput = (uint)RequireLong(request, "lastInput", 0, UInt32.MaxValue);
      uint? baseline = null;
      object rawBaseline;
      if (request.TryGetValue("baseline", out rawBaseline) && rawBaseline != null) baseline = (uint)RequireLong(request, "baseline", 0, UInt32.MaxValue);
      int idleMs = RequireInt(request, "idleMs", 0, MaxIdleWaitMs);
      Dictionary<string, object> gate = Ok();
      gate["gate"] = DecideInputGate(now, lastInput, baseline, idleMs);
      return gate;
    }
    if (command == "decide_restore") {
      bool prevValid = RequireBool(request, "prevValid");
      bool prevIsLine = RequireBool(request, "prevIsLine");
      bool currentIsLine = RequireBool(request, "currentIsLine");
      Dictionary<string, object> restore = Ok();
      restore["restore"] = DecideRestore(prevValid, prevIsLine, currentIsLine);
      return restore;
    }
    if (command == "is_subsequence") {
      string value = RequireString(request, "value", MaxRequestChars);
      string full = RequireString(request, "text", MaxRequestChars);
      Dictionary<string, object> sub = Ok();
      sub["subsequence"] = IsSubsequence(value, full);
      return sub;
    }
    if (command == "search_box_text") {
      Dictionary<string, object> box = Ok();
      box["text"] = SearchBoxText(RequireString(request, "text", MaxRequestChars));
      return box;
    }
    if (command == "normalize_ocr_name") {
      Dictionary<string, object> ocr = Ok();
      ocr["name"] = NormalizeOcrName(RequireString(request, "text", MaxRequestChars));
      return ocr;
    }
    if (command == "mention_input_value") {
      // F3〈標註〉：text 與 mentions → 標註完成後輸入框的 Value（不需要白名單）。
      string mentionText = RequireText(request);
      List<Mention> mentions = OptionalMentions(request, mentionText);
      Dictionary<string, object> mv = Ok();
      mv["value"] = mentions == null ? mentionText : MentionInputValue(mentionText, mentions);
      return mv;
    }
    if (command == "counts_as_user_input") {
      // 0.1.38：基準 tick 之後有輸入（tickChanged）時，游標位置（baseline、now，各為 [x, y] 或 null）相同才算使用者的操作。
      bool tickChanged = RequireBool(request, "tickChanged");
      Dictionary<string, object> input = Ok();
      input["userInput"] = CountsAsUserInput(tickChanged, OptionalPoint(request, "baseline"), OptionalPoint(request, "now"));
      return input;
    }
    if (command != "check_version" && command != "parse_chat_item" && command != "match_title" && command != "chat_kind"
        && command != "decide_send_result" && command != "decide_media_result" && command != "search_chat_range"
        && command != "search_message_range" && command != "decide_delete_match" && command != "decide_delete_menu"
        && command != "decide_delete_neighbors") throw new UiaFailure("uia_command_unknown");
    RequireWhitelist(whitelist, whitelistError);
    string version = RequireString(request, "version", 64);
    if (command == "decide_delete_match" || command == "decide_delete_menu" || command == "decide_delete_neighbors") return RunDeletePure(command, request, RequireProfile(whitelist, version));
    if (command == "search_message_range") {
      // 0.1.44：搜尋結果各列的 Name（names）→「訊息」區的列範圍；結果還沒出來為 null，沒有「訊息」區為 [0, 0]。
      List<string> names = RequireTail(request, "names", MaxListIndex);
      Profile sp = RequireProfile(whitelist, version);
      if (sp.ChatSearch == null || sp.ChatSearch.MessagesSection == null) throw new UiaFailure("uia_search_unsupported");
      int[] range = SearchSectionRange(names, sp.ChatSearch.MessagesSection, sp.ChatSearch, sp.Format.Separator);
      Dictionary<string, object> r = Ok();
      r["range"] = range == null ? null : new List<object> { range[0], range[1] };
      return r;
    }
    if (command == "search_chat_range") {
      // 0.1.40：搜尋結果各列的 Name（names）→ 聊天區的列範圍；結果還沒出來為 null。
      List<string> names = RequireTail(request, "names", MaxListIndex);
      Profile sp = RequireProfile(whitelist, version);
      if (sp.ChatSearch == null) throw new UiaFailure("uia_search_unsupported");
      int[] range = SearchChatRange(names, sp.ChatSearch, sp.Format.Separator);
      Dictionary<string, object> r = Ok();
      r["range"] = range == null ? null : new List<object> { range[0], range[1] };
      return r;
    }
    if (command == "decide_media_result") {
      // T6.3：圖片、檔案結果檢查一輪的輸入。另加 alertSeen（看過提示視窗）、watchDone（已觀察滿 alertWatchMs）。
      string media = OptionalMedia(request, true);
      if (media == null) throw new UiaFailure("uia_argument_invalid").With("argument", "media");
      int beforeCount = RequireInt(request, "beforeCount", 0, MaxListIndex);
      List<string> beforeTail = RequireTail(request, "beforeTail", MediaTailSize);
      string value = OptionalText(request, "value");
      object rawAfter;
      int? afterCount = null;
      List<string> afterTail = null;
      if (request.TryGetValue("afterCount", out rawAfter) && rawAfter != null) {
        afterCount = RequireInt(request, "afterCount", 0, MaxListIndex);
        afterTail = RequireTail(request, "afterTail", MediaTailSize + 2);
      }
      bool[] flags = new bool[3];
      string[] flagNames = new string[] { "alertSeen", "watchDone", "timedOut" };
      for (int i = 0; i < 3; i++) {
        object rawFlag;
        if (!request.TryGetValue(flagNames[i], out rawFlag) || !(rawFlag is bool)) throw new UiaFailure("uia_argument_invalid").With("argument", flagNames[i]);
        flags[i] = (bool)rawFlag;
      }
      Profile p = RequireProfile(whitelist, version);
      Dictionary<string, object> r = Ok();
      r["result"] = DecideMediaResult(value, media == "image" ? p.ImageDraftValue : null, beforeCount, beforeTail, afterCount, afterTail,
        flags[0], flags[1], flags[2], p.Format);
      return r;
    }
    if (command == "decide_send_result") {
      // 一輪結果檢查的輸入：value（輸入框 Value，讀不到為 null）、afterCount／afterLast（訊息清單，讀不到 afterCount 為 null）。
      string text = RequireText(request);
      string inputText = request.ContainsKey("inputText") ? RequireInputText(request) : text;
      int beforeCount = RequireInt(request, "beforeCount", 0, MaxListIndex);
      string beforeLast = OptionalText(request, "beforeLast");
      string value = OptionalText(request, "value");
      object rawAfter;
      int? afterCount = null;
      if (request.TryGetValue("afterCount", out rawAfter) && rawAfter != null) afterCount = RequireInt(request, "afterCount", 0, MaxListIndex);
      string afterPrev2 = OptionalText(request, "afterPrev2");
      string afterPrev = OptionalText(request, "afterPrev");
      string afterLast = OptionalText(request, "afterLast");
      object rawTimedOut;
      if (!request.TryGetValue("timedOut", out rawTimedOut) || !(rawTimedOut is bool)) throw new UiaFailure("uia_argument_invalid").With("argument", "timedOut");
      Profile p = RequireProfile(whitelist, version);
      Dictionary<string, object> r = Ok();
      r["result"] = DecideSendResult(value, text, inputText, beforeCount, beforeLast, afterCount, afterPrev2, afterPrev, afterLast, (bool)rawTimedOut, p.Format);
      return r;
    }
    if (command == "chat_kind") {
      // name：標題列通話鈕的 Name；沒有通話鈕時傳空字串。
      object rawName;
      string callName = request.TryGetValue("name", out rawName) ? rawName as string : null;
      if (callName == null || callName.Length > MaxNameChars) throw new UiaFailure("uia_argument_invalid").With("argument", "name");
      Profile p = RequireProfile(whitelist, version);
      Dictionary<string, object> r = Ok();
      r["chatKind"] = ChatKindOf(callName, p);
      return r;
    }
    if (command == "parse_chat_item") {
      string name = RequireString(request, "name", MaxNameChars);
      string title = RequireString(request, "title", MaxNameChars);
      string chatType = OptionalText(request, "chatType");
      Profile p = RequireProfile(whitelist, version);
      ChatItemInfo info = ParseChatItem(name, title, p.Format, ChatTypeOf(chatType, p));
      Dictionary<string, object> r = Ok();
      r["candidate"] = info != null;
      if (info != null) InfoFields(r, info);
      return r;
    }
    if (command == "match_title") {
      string current = RequireString(request, "current", MaxNameChars);
      string expected = RequireString(request, "expected", MaxNameChars);
      Profile p = RequireProfile(whitelist, version);
      Dictionary<string, object> r = Ok();
      // current 是標題列讀到的原始 Name（同 ReadTitles，先解碼）。
      r["match"] = MatchTitle(TitleBarName(current), expected, p.Format);
      return r;
    }
    RequireProfile(whitelist, version);
    Dictionary<string, object> ok = Ok();
    ok["version"] = version;
    return ok;
  }

  static Dictionary<string, object> RunLine(string command, Dictionary<string, object> request, Whitelist whitelist, string whitelistError) {
    if (command != "version" && command != "find_chat" && command != "open_chat" && command != "open_chat_by_message"
        && command != "current_title" && command != "read_messages"
        && command != "check_state" && command != "set_text" && command != "send_enter" && command != "check_result"
        && command != "paste_image" && command != "send_file" && command != "restore_foreground" && command != "foreground"
        && command != "line_windows" && command != "show_main" && command != "call_state" && command != "call_action" && command != "delete_message") throw new UiaFailure("uia_command_unknown");
    string callAction = null;
    if (command == "call_action") {
      callAction = RequireString(request, "action", 20);
      if (callAction != "answer" && callAction != "decline" && callAction != "hang_up" && callAction != "set_camera") {
        throw new UiaFailure("uia_argument_invalid").With("argument", "action");
      }
    }
    // 前景視窗：send_to_target 在開聊天室之前記下（開聊天室就會把 LINE 拉到前景），結果確定後用 restore_foreground 還原。不碰 LINE。
    if (command == "foreground") {
      Dictionary<string, object> fg = Ok();
      fg["hwnd"] = GetForegroundWindow().ToInt64();
      return fg;
    }
    // 先檢查參數，參數不對就不碰 LINE。
    string title = null, itemName = null, text = null, beforeLast = null, media = null, filePath = null;
    List<string> beforeTail = null;
    int index = 0, timeoutMs = 0, pollMs = 0, count = 0, beforeCount = 0, settleMs = 0, alertWatchMs = 0;
    // 不打擾使用者：set_text、paste_image 先等使用者閒置 idleMs（最多 idleWaitMs）；send_enter 用 inputTick 比對途中有沒有新輸入。
    int idleMs = 0, idleWaitMs = 0;
    uint? inputTick = null;
    long prevForeground = 0;
    if (command == "set_text" || command == "paste_image") {
      idleMs = OptionalInt(request, "idleMs", 0, MaxIdleWaitMs, DefaultIdleMs);
      idleWaitMs = OptionalInt(request, "idleWaitMs", 0, MaxIdleWaitMs, DefaultIdleWaitMs);
    }
    if (command == "send_enter" && request.ContainsKey("inputTick") && request["inputTick"] != null) {
      inputTick = (uint)RequireLong(request, "inputTick", 0, UInt32.MaxValue);
      if (request.ContainsKey("inputCursorX") && request.ContainsKey("inputCursorY")) {
        InputCursor = new ScreenPoint { X = (int)RequireLong(request, "inputCursorX", Int32.MinValue, Int32.MaxValue),
          Y = (int)RequireLong(request, "inputCursorY", Int32.MinValue, Int32.MaxValue) };
      }
    }
    if (command == "restore_foreground") prevForeground = RequireLong(request, "prev", 0, Int64.MaxValue);
    if (command == "check_state" || command == "set_text" || command == "send_enter" || command == "check_result"
        || command == "paste_image" || command == "send_file") {
      title = RequireString(request, "title", MaxNameChars);
    }
    if (command == "send_enter" || command == "check_result") media = OptionalMedia(request, command == "check_result");
    if (command == "set_text" || ((command == "send_enter" || command == "check_result") && media == null)) text = RequireText(request);
    // F3〈標註〉：set_text 的 mentions；send_enter 的 text 是標註後的 Value（含 U+FFFC），check_result 用 inputText 比對輸入框。
    List<Mention> mentions = command == "set_text" ? OptionalMentions(request, text) : null;
    string inputText = text;
    if (command == "check_result" && media == null && request.ContainsKey("inputText")) inputText = RequireInputText(request);
    if (command == "paste_image") {
      timeoutMs = OptionalInt(request, "timeoutMs", 500, 10000, 3000);
      pollMs = OptionalInt(request, "pollMs", 25, 1000, 100);
    }
    if (command == "send_file") {
      timeoutMs = OptionalInt(request, "dialogTimeoutMs", 1000, 15000, 5000);
      pollMs = OptionalInt(request, "pollMs", 25, 1000, 50);
    }
    if (command == "check_result" && media != null) alertWatchMs = OptionalInt(request, "alertWatchMs", 0, 20000, media == "file" ? 12000 : 3000);
    if (command == "set_text") {
      timeoutMs = OptionalInt(request, "timeoutMs", 200, 5000, 1500);
      pollMs = OptionalInt(request, "pollMs", 25, 1000, 100);
    }
    if (command == "check_result" && media != null) beforeTail = RequireTail(request, "beforeTail", MediaTailSize);
    if (command == "check_result") {
      beforeCount = RequireInt(request, "beforeCount", 0, MaxListIndex);
      beforeLast = OptionalText(request, "beforeLast");
      timeoutMs = OptionalInt(request, "timeoutMs", 500, 30000, 5000);
      pollMs = OptionalInt(request, "pollMs", 50, 2000, 250);
      settleMs = OptionalInt(request, "settleMs", 500, 10000, 1500);
    }
    string chatType = null;
    if (command == "check_state" || command == "set_text" || command == "send_enter" || command == "check_result"
        || command == "paste_image" || command == "send_file") chatType = OptionalText(request, "chatType");
    // 0.1.21：currentFilter=true 時不切「全部」篩選（切篩選要 SetFocus，會把 LINE 拉到前景）。呼叫者只在 DB 沒有同名聊天室時才這樣用。
    bool currentFilter = false;
    bool search = false;
    bool backgroundOnly = false;
    if (command == "find_chat" || command == "open_chat") {
      title = RequireString(request, "title", MaxNameChars);
      pollMs = OptionalInt(request, "pollMs", 50, 2000, 250);
      chatType = OptionalText(request, "chatType");
      if (request.ContainsKey("backgroundOnly")) backgroundOnly = RequireBool(request, "backgroundOnly");
      if (request.ContainsKey("currentFilter")) {
        if (!(request["currentFilter"] is bool)) throw new UiaFailure("uia_argument_invalid").With("argument", "currentFilter");
        currentFilter = (bool)request["currentFilter"];
      }
      // 0.1.40：search=true 用聊天清單搜尋框找、開（不切篩選、不切前景）；和 currentFilter 不能同時用。
      if (request.ContainsKey("search")) {
        if (!(request["search"] is bool) || ((bool)request["search"] && currentFilter)) throw new UiaFailure("uia_argument_invalid").With("argument", "search");
        search = (bool)request["search"];
      }
    }
    if (command == "read_messages") {
      title = RequireString(request, "title", MaxNameChars);
      count = OptionalInt(request, "count", 1, MaxMessageCount, 30);
      chatType = OptionalText(request, "chatType");
    }
    string query = null;
    if (command == "open_chat_by_message") {
      title = RequireString(request, "title", MaxNameChars);
      pollMs = OptionalInt(request, "pollMs", 50, 2000, 250);
      timeoutMs = OptionalInt(request, "timeoutMs", 500, 15000, 5000);
      chatType = OptionalText(request, "chatType");
      query = RequireString(request, "query", MaxSearchQueryChars);
      if (!ValidSearchQuery(query)) throw new UiaFailure("uia_argument_invalid").With("argument", "query");
    }
    if (command == "open_chat") {
      index = RequireInt(request, "index", 0, MaxListIndex);
      timeoutMs = OptionalInt(request, "timeoutMs", 500, 15000, 5000);
      if (request.ContainsKey("itemName")) itemName = RequireString(request, "itemName", MaxRequestChars);
    }
    DeleteNames deleteNames = null;
    bool deleteOwn = false;
    string deleteQuery = null;
    if (command == "delete_message") {
      title = RequireString(request, "title", MaxNameChars);
      chatType = OptionalText(request, "chatType");
      deleteNames = new DeleteNames();
      deleteNames.Target = new HashSet<string>(RequireDeleteNames(request), StringComparer.Ordinal);
      deleteNames.Prev = OptionalNeighborNames(request, "prevNames");
      deleteNames.Next = OptionalNeighborNames(request, "nextNames");
      deleteOwn = RequireBool(request, "own");
      if (request.ContainsKey("query")) deleteQuery = RequireString(request, "query", MaxDeleteQueryChars);
      pollMs = OptionalInt(request, "pollMs", 25, 1000, 50);
    }
    // 檔案路徑最後檢查（其他參數不對時先回參數錯誤）；存在與否也在碰 LINE 之前。
    if (command == "paste_image" || command == "send_file") filePath = RequireFilePath(request);
    RequireWhitelist(whitelist, whitelistError);
    LineProcess line = DetectLine(whitelist.ProcessName);
    // 還原前景不讀 LINE 畫面，只需要 LINE 的程序（判斷視窗屬於誰）。
    if (command == "restore_foreground") return RestoreForeground(line, prevForeground);
    // 送出中的光暈（0.1.36）：LINE 可見頂層視窗的螢幕矩形，只讀，不碰 LINE。
    if (command == "line_windows") return LineWindows(line);
    if (command == "show_main") {
      try {
        Profile showProfile = RequireProfile(whitelist, line.Version);
        return ShowMain(whitelist, showProfile, line);
      } catch (UiaFailure f) {
        if (!f.Extra.ContainsKey("version")) f.Extra["version"] = line.Version;
        throw;
      } catch (ElementNotAvailableException) {
        throw new UiaFailure("uia_element_unavailable").With("version", line.Version);
      }
    }
    if (command == "call_state" || command == "call_action") {
      try {
        bool callMeasured;
        Profile callProfile = SelectProfile(whitelist, line.Version, out callMeasured);
        return command == "call_state" ? CallState(callProfile, line) : CallAction(callProfile, line, callAction, callMeasured);
      } catch (UiaFailure f) {
        if (!f.Extra.ContainsKey("version")) f.Extra["version"] = line.Version;
        throw;
      } catch (ElementNotAvailableException) {
        throw new UiaFailure("uia_element_unavailable").With("version", line.Version);
      }
    }
    try {
      Profile profile = RequireProfile(whitelist, line.Version);
      ChatTypeKind chatKind = ChatTypeOf(chatType, profile);  // 白名單沒有這個 chatType 時，在讀 LINE 畫面之前回參數錯誤
      InputTitleNoCallButton = chatKind != null && chatKind.TitleNoCallButton;
      // 等閒置在讀畫面之前：等待期間畫面可能變了。前景視窗在動手前記下，送完由 TS 呼叫 restore_foreground 還回去。
      // 背景輸入（2026-12-09）：set_text 走背景訊息，不碰前景；只有 LINE 正在前景（使用者可能正在 LINE 打字）時才等閒置。
      // paste_image 用 SendInput Ctrl+V，一定要等閒置。
      uint? idleBaseline = null;
      IntPtr foreground = IntPtr.Zero;
      if (command == "paste_image" || (command == "set_text" && IsLineWindow(GetForegroundWindow(), line))) {
        idleBaseline = WaitIdle(idleMs, idleWaitMs);
      }
      // 0.1.37：只在會打擾使用者時才等閒置：切篩選（一定切前景）；開聊天室時 LINE 在前景（使用者可能正在 LINE 打字，
      // 換掉主視窗的聊天室會取消組字）。LINE 不在前景時背景點擊開啟不影響使用者，不等；退回 Invoke（會切前景）前在 OpenChat 裡等。
      // 0.1.40：search 打字進搜尋框、換掉清單，LINE 在前景時同樣先等閒置；LINE 不在前景時全程背景，不等。
      bool lineInFront = IsLineWindow(GetForegroundWindow(), line);
      if (((command == "open_chat" || command == "open_chat_by_message") && lineInFront) ||(command == "find_chat" && !currentFilter && (!search || lineInFront))) {
        WaitIdle(GuardIdleMs, GuardIdleWaitMs);
      }
      if (command == "set_text" || command == "paste_image") foreground = GetForegroundWindow();
      Scene scene = Observe(line, profile);
      List<object> checkpoints = CheckStructure(profile, scene);
      if (command == "version") {
        Dictionary<string, object> r = Ok();
        r["version"] = line.Version;
        r["checkpoints"] = checkpoints;
        return r;
      }
      // find_chat、open_chat 都先把篩選切回「全部」，兩次列舉的清單才一致，也不會漏掉同名候選。
      // 0.1.21：currentFilter 時沿用目前的篩選（不碰焦點）。
      if (command == "find_chat" && search) return FindChatBySearch(profile, scene, line, title, chatKind, pollMs);
      if (command == "find_chat") {
        return FindChat(profile, currentFilter ? scene : EnsureAllFilter(profile, scene, line, pollMs), title, chatKind, line.Version);
      }
      if (command == "open_chat") {
        return OpenChat(profile, currentFilter || search ? scene : EnsureAllFilter(profile, scene, line, pollMs), line, index, title, itemName, chatKind,
          timeoutMs, pollMs, search, backgroundOnly);
      }
      if (command == "open_chat_by_message") return OpenChatByMessage(profile, scene, line, title, query, chatKind, timeoutMs, pollMs);
      if (command == "delete_message") return DeleteMessage(profile, line, title, deleteNames, deleteOwn, deleteQuery, pollMs);
      if (command == "read_messages") return ReadMessages(profile, scene, title, count, line.Version, ChatTypeOf(chatType, profile));
      if (command == "check_state") return CheckState(profile, scene, title, line.Version);
      if (command == "set_text") return SetText(profile, scene, line, title, text, timeoutMs, pollMs, idleBaseline, foreground, idleMs, idleWaitMs, mentions,
        request.ContainsKey("backgroundOnly") && RequireBool(request, "backgroundOnly"));
      if (command == "send_enter") return SendEnter(profile, scene, line, title, media == "image" ? profile.ImageDraftValue : text, inputTick);
      if (command == "check_result" && media != null) {
        return CheckMediaResult(profile, line, title, media, beforeCount, beforeTail, Math.Max(timeoutMs, alertWatchMs + 2 * pollMs), pollMs, settleMs, alertWatchMs);
      }
      if (command == "check_result") return CheckResult(profile, line, title, text, inputText, beforeCount, beforeLast, timeoutMs, pollMs, settleMs);
      if (command == "paste_image") return PasteImage(profile, scene, line, title, filePath, timeoutMs, pollMs, idleBaseline.Value, foreground);
      if (command == "send_file") return SendFile(profile, scene, line, title, filePath, timeoutMs, pollMs);
      return CurrentTitle(profile, scene, line.Version);
    } catch (UiaFailure f) {
      if (!f.Extra.ContainsKey("version")) f.Extra["version"] = line.Version;
      throw;
    } catch (ElementNotAvailableException) {
      throw new UiaFailure("uia_element_unavailable").With("version", line.Version);
    }
  }

  static void RequireWhitelist(Whitelist whitelist, string whitelistError) {
    if (whitelist == null) throw new UiaFailure(whitelistError ?? "uia_whitelist_unreadable");
  }

  static string RequireString(Dictionary<string, object> request, string key, int maxLength) {
    object v;
    string s = request.TryGetValue(key, out v) ? v as string : null;
    if (s == null || s.Trim().Length == 0 || s.Length > maxLength) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return s;
  }

  static int RequireInt(Dictionary<string, object> request, string key, int min, int max) {
    object v;
    if (!request.TryGetValue(key, out v) || !(v is int) || (int)v < min || (int)v > max) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return (int)v;
  }

  // 整數參數，可超過 int 範圍（JavaScriptSerializer 超過 int 的整數是 long）：tick、hwnd 用。
  static long RequireLong(Dictionary<string, object> request, string key, long min, long max) {
    object v;
    long n;
    if (!request.TryGetValue(key, out v)) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    if (v is int) n = (int)v;
    else if (v is long) n = (long)v;
    else throw new UiaFailure("uia_argument_invalid").With("argument", key);
    if (n < min || n > max) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return n;
  }

  static bool RequireBool(Dictionary<string, object> request, string key) {
    object v;
    if (!request.TryGetValue(key, out v) || !(v is bool)) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return (bool)v;
  }

  // 游標位置 [x, y]（整數）；沒有或 null → null。
  static ScreenPoint? OptionalPoint(Dictionary<string, object> request, string key) {
    object v;
    if (!request.TryGetValue(key, out v) || v == null) return null;
    object[] xy = v as object[];
    if (xy == null || xy.Length != 2 || !(xy[0] is int) || !(xy[1] is int)) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return new ScreenPoint { X = (int)xy[0], Y = (int)xy[1] };
  }

  // 要送出的文字：1～MaxTextChars 字、不是只有空白、不含控制字元（換行、Tab 沒有實測：Enter 在輸入框裡就是送出）。
  static string RequireText(Dictionary<string, object> request) {
    return RequireTextKey(request, "text");
  }

  static string RequireInputText(Dictionary<string, object> request) {
    return RequireTextKey(request, "inputText");
  }

  static string RequireTextKey(Dictionary<string, object> request, string key) {
    string s = RequireString(request, key, MaxTextChars);
    foreach (char c in s) if (Char.IsControl(c)) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return s;
  }

  // T6.3：media 參數。send_enter 只收 "image"；check_result 收 "image"、"file"。沒有給時是文字。
  static string OptionalMedia(Dictionary<string, object> request, bool allowFile) {
    object v;
    if (!request.TryGetValue("media", out v) || v == null) return null;
    string s = v as string;
    if (s != "image" && !(allowFile && s == "file")) throw new UiaFailure("uia_argument_invalid").With("argument", "media");
    return s;
  }

  // T6.3：要送的檔案。完整的本機絕對路徑（不含控制字元），而且是現存的檔案；大小與副檔名由呼叫者先檢查（F3〈已決定〉）。
  // 回應不帶路徑。
  static string RequireFilePath(Dictionary<string, object> request) {
    string s = RequireString(request, "path", MaxPathChars);
    foreach (char c in s) if (Char.IsControl(c)) throw new UiaFailure("uia_argument_invalid").With("argument", "path");
    bool rooted;
    try { rooted = Path.IsPathRooted(s) && Path.GetFullPath(s) == s; } catch (Exception) { rooted = false; }
    if (!rooted) throw new UiaFailure("uia_argument_invalid").With("argument", "path");
    if (!File.Exists(s)) throw new UiaFailure("uia_file_unreadable");
    return s;
  }

  // T6.3：訊息清單最後幾項的 Name（字串陣列，0～maxCount 項，由舊到新）。
  static List<string> RequireTail(Dictionary<string, object> request, string key, int maxCount) {
    object v;
    object[] items = request.TryGetValue(key, out v) ? v as object[] : null;
    if (items == null || items.Length > maxCount) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    var tail = new List<string>();
    foreach (object item in items) {
      string s = item as string;
      if (s == null || s.Length > MaxRequestChars) throw new UiaFailure("uia_argument_invalid").With("argument", key);
      tail.Add(s);
    }
    return tail;
  }

  // 可以是 null 或字串（例如訊息清單是空的，沒有最後一項）。
  static string OptionalText(Dictionary<string, object> request, string key) {
    object v;
    if (!request.TryGetValue(key, out v) || v == null) return null;
    string s = v as string;
    if (s == null || s.Length > MaxRequestChars) throw new UiaFailure("uia_argument_invalid").With("argument", key);
    return s;
  }

  /// <summary>T9.2 呼叫者傳入的 DB chatType 對應到的種類格式；沒有傳時為 null（用 nameFormat）。白名單沒有這個 chatType 時回參數錯誤。</summary>
  static ChatTypeKind ChatTypeOf(string chatType, Profile p) {
    if (chatType == null) return null;
    ChatTypeKind kind;
    if (!p.ChatTypes.TryGetValue(chatType, out kind)) throw new UiaFailure("uia_argument_invalid").With("argument", "chatType");
    return kind;
  }

  static int OptionalInt(Dictionary<string, object> request, string key, int min, int max, int fallback) {
    object v;
    if (!request.TryGetValue(key, out v) || v == null) return fallback;
    return RequireInt(request, key, min, max);
  }

  static Dictionary<string, object> Ok() {
    var r = new Dictionary<string, object>();
    r["ok"] = true;
    return r;
  }

  static Dictionary<string, object> Fail(string code) {
    var r = new Dictionary<string, object>();
    r["ok"] = false;
    r["code"] = code;
    return r;
  }

  static Dictionary<string, object> WithId(Dictionary<string, object> result, object id) {
    if (id == null) return result;
    var r = new Dictionary<string, object>();
    r["id"] = id;
    foreach (KeyValuePair<string, object> e in result) r[e.Key] = e.Value;
    return r;
  }

  // ---------------- LINE 程序與版本 ----------------

  const uint ProcessQueryLimitedInformation = 0x1000;
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);

  // ---------------- 送出中的光暈（0.1.36） ----------------
  [StructLayout(LayoutKind.Sequential)] struct WindowRect { public int Left, Top, Right, Bottom; }
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out WindowRect value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  const int DwmExtendedFrameBounds = 9, DwmCloaked = 14, MaxLineWindows = 8, MinLineWindowSide = 120;

  // LINE 程序的可見頂層視窗（不含最小化、被 DWM 隱藏、太小、有擁有者的彈出視窗），回傳實體像素的螢幕矩形（程序已 SetProcessDPIAware）。
  static Dictionary<string, object> LineWindows(LineProcess line) {
    var windows = new List<object>();
    EnumWindows(delegate (IntPtr window, IntPtr param) {
      if (windows.Count >= MaxLineWindows || !IsWindowVisible(window) || IsIconic(window) || GetWindow(window, GwOwner) != IntPtr.Zero) return true;
      uint pid;
      if (GetWindowThreadProcessId(window, out pid) == 0 || !line.ProcessIds.Contains((int)pid)) return true;
      int cloaked;
      if (DwmGetWindowAttribute(window, DwmCloaked, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      WindowRect r;
      if (DwmGetWindowAttribute(window, DwmExtendedFrameBounds, out r, Marshal.SizeOf(typeof(WindowRect))) != 0) return true;
      if (r.Right - r.Left < MinLineWindowSide || r.Bottom - r.Top < MinLineWindowSide) return true;
      if (!PartlyOnTop(window, r)) return true;
      var w = new Dictionary<string, object>();
      w["hwnd"] = window.ToInt64();
      w["x"] = r.Left; w["y"] = r.Top; w["width"] = r.Right - r.Left; w["height"] = r.Bottom - r.Top;
      windows.Add(w);
      return true;
    }, IntPtr.Zero);
    Dictionary<string, object> result = Ok();
    result["windows"] = windows;
    return result;
  }

  [StructLayout(LayoutKind.Sequential)] internal struct ScreenPoint { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(ScreenPoint point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  const uint GaRoot = 2;
  const int OnTopInset = 40;

  // 視窗被蓋住時不框（LINE 常留著被主視窗或別的程式蓋住的舊視窗）：中心和四個內縮角，至少一點的最上層就是這個視窗。
  static bool PartlyOnTop(IntPtr window, WindowRect r) {
    int cx = (r.Left + r.Right) / 2, cy = (r.Top + r.Bottom) / 2;
    int[,] points = { { cx, cy }, { r.Left + OnTopInset, r.Top + OnTopInset }, { r.Right - OnTopInset, r.Top + OnTopInset },
      { r.Left + OnTopInset, r.Bottom - OnTopInset }, { r.Right - OnTopInset, r.Bottom - OnTopInset } };
    for (int i = 0; i < points.GetLength(0); i++) {
      IntPtr hit = WindowFromPoint(new ScreenPoint { X = points[i, 0], Y = points[i, 1] });
      if (hit != IntPtr.Zero && GetAncestor(hit, GaRoot) == window) return true;
    }
    return false;
  }
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  const int SwRestore = 9;
  const uint WmKeyDown = 0x0100;
  const uint WmKeyUp = 0x0101;
  const int VkSpace = 0x20;
  const int SpaceDownLParam = 0x00390001;            // repeat 1、scan code 0x39
  const int SpaceUpLParam = unchecked((int)0xC0390001); // 加上 previous-state 與 transition 位元
  const int VkReturn = 0x0D;
  const int ReturnDownLParam = 0x001C0001;            // repeat 1、scan code 0x1C（研究原型 uia-write-test.ps1 postenter 的值）
  const int ReturnUpLParam = unchecked((int)0xC01C0001);

  sealed class LineProcess {
    public readonly HashSet<int> ProcessIds = new HashSet<int>();
    public string Version;
  }

  static LineProcess DetectLine(string processName) {
    Process[] processes = Process.GetProcessesByName(processName);
    if (processes.Length == 0) throw new UiaFailure("uia_line_not_running");
    var line = new LineProcess();
    var perProcess = new List<string>();
    foreach (Process p in processes) {
      using (p) {
        line.ProcessIds.Add(p.Id);
        perProcess.Add(ReadFileVersion(p.Id));
      }
    }
    line.Version = DecideLineVersion(perProcess);
    return line;
  }

  // 純函式：每個 LINE 程序讀到的版本（讀不到為 null）→ 共同版本。T5.1 審查第 3 項：任何一個程序讀不到版本就拒絕，
  // 不能因為其他程序的版本在白名單內，就操作版本未確認的 PID 的視窗。
  internal static string DecideLineVersion(IList<string> perProcess) {
    if (perProcess.Count == 0) throw new UiaFailure("uia_line_not_running");
    var versions = new SortedSet<string>(StringComparer.Ordinal);
    foreach (string v in perProcess) {
      if (v == null) throw new UiaFailure("uia_line_version_unreadable");
      versions.Add(v);
    }
    if (versions.Count > 1) throw new UiaFailure("uia_line_version_ambiguous").With("versions", new List<string>(versions));
    return versions.Min;
  }

  // LINE.exe 的檔案版本（和 check.ps1 的 VersionInfo.FileVersion 相同，例如 26.6.0.4004）。不回傳路徑（含使用者名稱）。
  static string ReadFileVersion(int processId) {
    IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, processId);
    if (handle == IntPtr.Zero) return null;
    try {
      var buffer = new StringBuilder(1024);
      int size = buffer.Capacity;
      if (!QueryFullProcessImageNameW(handle, 0, buffer, ref size)) return null;
      FileVersionInfo info = FileVersionInfo.GetVersionInfo(buffer.ToString(0, size));
      if (info.FileMajorPart == 0 && info.FileMinorPart == 0 && info.FileBuildPart == 0 && info.FilePrivatePart == 0) return null;
      return String.Format("{0}.{1}.{2}.{3}", info.FileMajorPart, info.FileMinorPart, info.FileBuildPart, info.FilePrivatePart);
    } catch (Exception) {
      return null;
    } finally {
      CloseHandle(handle);
    }
  }

  // ---------------- 叫出主視窗（show_main） ----------------

  const int ShowMainTimeoutMs = 15000;
  const int ShowMainPollMs = 250;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfoW {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInformationW { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string applicationName, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles,
    uint creationFlags, IntPtr environment, string currentDirectory, ref StartupInfoW startupInfo, out ProcessInformationW processInformation);

  static string ImagePathOf(int processId) {
    IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, processId);
    if (handle == IntPtr.Zero) return null;
    try {
      var buffer = new StringBuilder(1024);
      int size = buffer.Capacity;
      if (!QueryFullProcessImageNameW(handle, 0, buffer, ref size)) return null;
      return buffer.ToString(0, size);
    } finally {
      CloseHandle(handle);
    }
  }

  static string FileVersionOfPath(string path) {
    try {
      FileVersionInfo info = FileVersionInfo.GetVersionInfo(path);
      if (info.FileMajorPart == 0 && info.FileMinorPart == 0 && info.FileBuildPart == 0 && info.FilePrivatePart == 0) return null;
      return String.Format("{0}.{1}.{2}.{3}", info.FileMajorPart, info.FileMinorPart, info.FileBuildPart, info.FilePrivatePart);
    } catch (Exception) {
      return null;
    }
  }

  // 主視窗被關閉時（LINE 只剩系統匣圖示），以執行中 LINE 程序自己的映像檔、無引數再執行一次，讓既有程序重建主視窗。不結束任何程序，不回傳路徑。
  static Dictionary<string, object> ShowMain(Whitelist whitelist, Profile profile, LineProcess line) {
    List<AutomationElement> mains = TopWindows(line, profile.MainWindowClass);
    if (mains.Count > 1) throw new UiaFailure("uia_main_window_ambiguous");
    if (mains.Count == 1) {
      Dictionary<string, object> present = Ok();
      present["shown"] = false;
      return present;
    }
    string imagePath = null;
    foreach (int pid in line.ProcessIds) {
      string p = ImagePathOf(pid);
      if (p == null || (imagePath != null && !String.Equals(imagePath, p, StringComparison.OrdinalIgnoreCase))) {
        throw new UiaFailure("uia_main_window_restore_unavailable");
      }
      imagePath = p;
    }
    if (imagePath == null || FileVersionOfPath(imagePath) != line.Version) throw new UiaFailure("uia_main_window_restore_unavailable");
    var before = new HashSet<int>(line.ProcessIds);
    var watch = Stopwatch.StartNew();
    // CreateProcessW with bInheritHandles = false: the started LINE.exe must not inherit the stdin/stdout pipes of this process.
    var startInfo = new StartupInfoW();
    startInfo.cb = Marshal.SizeOf(typeof(StartupInfoW));
    ProcessInformationW created;
    var commandLine = new StringBuilder("\"" + imagePath + "\"");
    if (!CreateProcessW(imagePath, commandLine, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, Path.GetDirectoryName(imagePath), ref startInfo, out created)) {
      throw new UiaFailure("uia_main_window_restore_unavailable").With("cause", Marshal.GetLastWin32Error().ToString());
    }
    CloseHandle(created.hProcess);
    CloseHandle(created.hThread);
    while (watch.ElapsedMilliseconds < ShowMainTimeoutMs) {
      Thread.Sleep(ShowMainPollMs);
      AutomationElementCollection found = AutomationElement.RootElement.FindAll(TreeScope.Children,
        new PropertyCondition(AutomationElement.ClassNameProperty, profile.MainWindowClass));
      foreach (AutomationElement e in found) {
        int pid;
        try { pid = e.Current.ProcessId; } catch (ElementNotAvailableException) { continue; }
        if (before.Contains(pid)) {
          Dictionary<string, object> shown = Ok();
          shown["shown"] = true;
          shown["ms"] = (int)watch.ElapsedMilliseconds;
          return shown;
        }
        bool isLine = false;
        try { using (Process owner = Process.GetProcessById(pid)) { isLine = String.Equals(owner.ProcessName, whitelist.ProcessName, StringComparison.OrdinalIgnoreCase); } }
        catch (Exception) { }
        if (isLine) throw new UiaFailure("uia_main_window_restore_new_process");
      }
    }
    throw new UiaFailure("uia_main_window_restore_timeout");
  }

  // ---------------- UIA 樹快照 ----------------

  sealed class Node {
    public AutomationElement Element;
    public string ClassName;
    public string ControlType;
    public string Chain;          // ClassName 鏈，空 ClassName 寫成 _
    public string Path;           // ClassName[兄弟 index] 鏈，和 survey dump 的 path 相同
    public int SameClassIndex;
    public bool HasInvoke, HasWindow, HasSelection;
    public readonly List<Node> Children = new List<Node>();
  }

  sealed class WindowTree {
    public string Kind;           // "main" 或 "separate"
    public readonly List<Node> Nodes = new List<Node>();
  }

  sealed class Scene {
    public WindowTree Main;
    public readonly List<WindowTree> ChatWindows = new List<WindowTree>();
  }

  static List<AutomationElement> TopWindows(LineProcess line, string className) {
    var result = new List<AutomationElement>();
    AutomationElementCollection found = AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ClassNameProperty, className));
    foreach (AutomationElement e in found) {
      int pid;
      try { pid = e.Current.ProcessId; } catch (ElementNotAvailableException) { continue; }
      if (line.ProcessIds.Contains(pid)) result.Add(e);
    }
    return result;
  }

  static Scene Observe(LineProcess line, Profile profile) {
    List<AutomationElement> mains = TopWindows(line, profile.MainWindowClass);
    if (mains.Count == 0) throw new UiaFailure("uia_main_window_not_found");
    if (mains.Count > 1) throw new UiaFailure("uia_main_window_ambiguous");
    var scene = new Scene();
    scene.Main = Snapshot(mains[0], "main");
    foreach (AutomationElement w in TopWindows(line, profile.ChatWindowClass)) scene.ChatWindows.Add(Snapshot(w, "separate"));
    return scene;
  }

  // 一次取回整個視窗子樹（Raw view）的 ClassName、ControlType 與三個 pattern 是否可用；不取 Name。
  static WindowTree Snapshot(AutomationElement top, string kind) {
    var request = new CacheRequest();
    request.TreeFilter = Automation.RawViewCondition;
    request.TreeScope = TreeScope.Subtree;
    request.AutomationElementMode = AutomationElementMode.Full;
    request.Add(AutomationElement.ClassNameProperty);
    request.Add(AutomationElement.ControlTypeProperty);
    request.Add(AutomationElement.IsInvokePatternAvailableProperty);
    request.Add(AutomationElement.IsWindowPatternAvailableProperty);
    request.Add(AutomationElement.IsSelectionPatternAvailableProperty);
    AutomationElement cached;
    using (request.Activate()) { cached = top.GetUpdatedCache(request); }
    var tree = new WindowTree();
    tree.Kind = kind;
    Build(cached, null, 0, 0, tree.Nodes);
    return tree;
  }

  static Node Build(AutomationElement e, Node parent, int index, int sameClassIndex, List<Node> all) {
    var n = new Node();
    n.Element = e;
    n.ClassName = e.Cached.ClassName ?? "";
    ControlType type = e.Cached.ControlType;
    n.ControlType = type == null ? "" : type.ProgrammaticName.Replace("ControlType.", "");
    n.HasInvoke = CachedTrue(e, AutomationElement.IsInvokePatternAvailableProperty);
    n.HasWindow = CachedTrue(e, AutomationElement.IsWindowPatternAvailableProperty);
    n.HasSelection = CachedTrue(e, AutomationElement.IsSelectionPatternAvailableProperty);
    string segment = n.ClassName.Length == 0 ? "_" : n.ClassName;
    n.Chain = parent == null ? segment : parent.Chain + "/" + segment;
    n.Path = (parent == null ? "" : parent.Path + "/") + n.ClassName + "[" + index + "]";
    n.SameClassIndex = sameClassIndex;
    all.Add(n);
    AutomationElementCollection children = e.CachedChildren;
    if (children != null) {
      var sameClass = new Dictionary<string, int>(StringComparer.Ordinal);
      int i = 0;
      foreach (AutomationElement child in children) {
        string cls = child.Cached.ClassName ?? "";
        int seen;
        sameClass.TryGetValue(cls, out seen);
        sameClass[cls] = seen + 1;
        n.Children.Add(Build(child, n, i, seen, all));
        i++;
      }
    }
    return n;
  }

  static bool CachedTrue(AutomationElement e, AutomationProperty property) {
    object v = e.GetCachedPropertyValue(property, true);
    return v is bool && (bool)v;
  }

  static string LiveName(Node n) {
    return n.Element.Current.Name ?? "";
  }

  static bool Matches(Selector s, Node n) {
    return s.Chain.IsMatch(n.Chain)
      && (s.ControlType == null || n.ControlType == s.ControlType)
      && (s.SameClassIndex < 0 || n.SameClassIndex == s.SameClassIndex)
      && (s.PathRegex == null || s.PathRegex.IsMatch(n.Path));
  }

  // ---------------- T5.3 送文字（F3〈送出流程〉3～5、〈元件拆分〉） ----------------

  sealed class InputTarget {
    public OpenTitle Chat;
    public Node Input;
    public ValuePattern Value;
  }

  // 定位（四個 T5.3 指令共用）：標題相符的已開聊天室（DecideOpened：剛好一個相符、所有已開聊天室標題都讀得到、
  // group_suffix 要 chatKind 是 group）；在主視窗時要在「聊天」分頁；它所在的視窗裡標題列剛好一個、輸入框（白名單 inputBox）
  // 剛好一個而且有 ValuePattern。一個視窗只有一個 ChatMessagePanel，所以輸入框屬於這個聊天室。
  static InputTarget LocateInput(Profile profile, Scene scene, string title) {
    return LocateInput(profile, scene, title, InputTitleNoCallButton);
  }

  // community：F3〈刪除訊息〉社群標題列是「名稱, N人」而且沒有通話鈕（chatKind 讀成 unknown），unknown 當作 group；
  // 刪除不用輸入框，主視窗左側停在別的分頁（好友等）時右側聊天室仍開著，不要求「聊天」分頁。
  static InputTarget LocateInput(Profile profile, Scene scene, string title, bool community) {
    bool panelSeen;
    List<OpenTitle> opened = ReadTitles(profile, scene, out panelSeen);
    var kinds = new List<string>();
    foreach (OpenTitle t in opened) kinds.Add(community && t.Kind == "unknown" ? "group" : t.Kind);
    int chosen = opened.Count == 0 ? -1 : DecideOpened(TitleMatches(opened, title, profile), kinds);
    if (chosen < 0) throw new UiaFailure("uia_state_chat_not_found");
    OpenTitle chat = opened[chosen];
    WindowTree tree = chat.Tree;
    if (!community && tree.Kind == "main" && !tree.Nodes.Exists(delegate (Node n) { return profile.ChatsTab.IsMatch(n.Chain); })) {
      throw new UiaFailure("uia_state_not_chat_tab");
    }
    int titleBars = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.ChatTitleBar, n); }).Count;
    List<Node> inputs = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.InputBox, n); });
    if (titleBars != 1 || inputs.Count != 1) throw new UiaFailure("uia_state_input_not_found").With("matched", inputs.Count);
    object pattern;
    if (!inputs[0].Element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) throw new UiaFailure("uia_state_input_not_found").With("matched", 1);
    var target = new InputTarget();
    target.Chat = chat;
    target.Input = inputs[0];
    target.Value = (ValuePattern)pattern;
    return target;
  }

  static string InputValue(InputTarget t) {
    return t.Value.Current.Value ?? "";
  }

  // 該視窗訊息清單的項目數、最後一項與倒數第二項的 Name（沒有時為 null）。訊息清單要剛好一個。
  static int MessageSnapshot(Profile profile, WindowTree tree, out string prev, out string last) {
    string prev2;
    return MessageSnapshot(profile, tree, out prev2, out prev, out last);
  }

  // 同上，另外回傳倒數第三項的 Name（跨日的日期分隔判斷用）。
  static int MessageSnapshot(Profile profile, WindowTree tree, out string prev2, out string prev, out string last) {
    List<Node> lists = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.MessageList, n); });
    if (lists.Count != 1) throw new UiaFailure("uia_message_list_not_found").With("matched", lists.Count);
    var items = new List<Node>();
    foreach (Node child in lists[0].Children) if (Matches(profile.MessageItem, child)) items.Add(child);
    last = items.Count == 0 ? null : LiveName(items[items.Count - 1]);
    prev = items.Count < 2 ? null : LiveName(items[items.Count - 2]);
    prev2 = items.Count < 3 ? null : LiveName(items[items.Count - 3]);
    return items.Count;
  }

  // 只在輸入框的內容完全等於這次填的 text 時清空，回傳是否清空成功（清空後 Value 是空字串）。內容不是 text 就不動，回 false。
  // UIA 的 ValuePattern 沒有「比對後寫入」：讀到 text 和寫入 "" 之間（同一個程序內連續兩個呼叫）使用者剛好打字的話，那幾個字會被清掉；
  // 這個空窗無法再縮小，F3 已寫明。
  static bool ClearOwnText(InputTarget t, string text) {
    try {
      if (!String.Equals(InputValue(t), text, StringComparison.Ordinal)) return false;
      t.Value.SetValue("");
      return InputValue(t).Length == 0;
    } catch (Exception) {
      return false;
    }
  }

  const int AlertCloseWaitMs = 2000;

  // 這個聊天室視窗或主視窗底下的 LINE 提示視窗（AlertWindow，owned window）。
  static List<Node> Alerts(Profile profile, Scene scene) {
    var found = new List<Node>();
    found.AddRange(scene.Main.Nodes.FindAll(delegate (Node n) { return Matches(profile.AlertWindow, n); }));
    foreach (WindowTree t in scene.ChatWindows) found.AddRange(t.Nodes.FindAll(delegate (Node n) { return Matches(profile.AlertWindow, n); }));
    return found;
  }

  // 用 WindowPattern.Close 關閉提示視窗，不選任何按鈕（格式不支援的視窗有「傳送」：按了會壓縮後送出）。
  // 關閉後重新觀察，AlertCloseWaitMs 內提示視窗都消失才回 true；沒有消失（沒有 WindowPattern、Close 失敗）回 false，呼叫者要回報（第 1 輪審查 P2）。
  static bool CloseAlerts(Profile profile, LineProcess line, List<Node> alerts) {
    foreach (Node n in alerts) {
      try {
        object pattern;
        if (n.Element.TryGetCurrentPattern(WindowPattern.Pattern, out pattern)) ((WindowPattern)pattern).Close();
      } catch (ElementNotAvailableException) {
      } catch (InvalidOperationException) {
      }
    }
    Stopwatch watch = Stopwatch.StartNew();
    while (true) {
      try {
        if (Alerts(profile, Observe(line, profile)).Count == 0) return true;
      } catch (UiaFailure) {
      } catch (ElementNotAvailableException) {
      }
      if (watch.ElapsedMilliseconds >= AlertCloseWaitMs) return false;
      Thread.Sleep(100);
    }
  }

  // 圖片、檔案的結果檢查比對訊息清單最後幾項（MediaTailSize）。送失敗的檔案項目會固定在清單最後（T6.3 實測），新訊息插在它前面。
  const int MediaTailSize = 8;

  // 訊息清單最後 size 項的 Name（由舊到新；不足 size 項時是全部）。
  static List<string> MessageTail(Profile profile, WindowTree tree, int size) {
    List<Node> lists = tree.Nodes.FindAll(delegate (Node n) { return Matches(profile.MessageList, n); });
    if (lists.Count != 1) throw new UiaFailure("uia_message_list_not_found").With("matched", lists.Count);
    var items = new List<Node>();
    foreach (Node child in lists[0].Children) if (Matches(profile.MessageItem, child)) items.Add(child);
    var tail = new List<string>();
    for (int i = Math.Max(0, items.Count - size); i < items.Count; i++) tail.Add(LiveName(items[i]));
    return tail;
  }
}
