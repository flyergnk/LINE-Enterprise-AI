import {
  ChatTypeSchema, OFFICIAL_LINE_FIND_CHAT_TITLE_MAX_CHARS, OFFICIAL_LINE_FIND_CHAT_TOOL_NAME, OFFICIAL_LINE_SEND_MAX_ITEMS,
  OFFICIAL_LINE_SEND_PATH_MAX_CHARS, OFFICIAL_LINE_SEND_TEXT_MAX_CHARS, OFFICIAL_LINE_SEND_TOOL_NAME, OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME,
} from '@line-agent/contracts';

/**
 * official_line_find_chat: the tool text is all that an external agent has, so it names the source of the arguments, the refusals, the
 * waiting time, the result fields and every code.
 */
export const OFFICIAL_LINE_FIND_CHAT_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_FIND_CHAT_TOOL_NAME,
  description:
    'Finds one chat of the Primary Admin account in the official LINE client on this computer and opens it there. ' +
    'Take `chatType`, `chatId` and `title` from one row of `list_targets`. Use a row of the Primary Admin account (the row `accountId` is the Primary Admin account). `title` is the `conversationTitle` of that row. ' +
    'A row with `role: "primary_admin"` is the chat with the Agent account: the tool refuses it with `official_line_target_has_agent`. ' +
    'The tool refuses a chat whose permission level is `hidden` (`official_line_permission_hidden`). ' +
    'When chats have the same name, the tool compares the latest messages of the chat with the stored record and opens the right one. ' +
    'On success the result has: `title` (the name that the client shows), `window` (`main` or `separate`), `alreadyOpen` (true when the chat was open before the call), ' +
    '`titleMatch` (`exact` or `group_suffix`; null when the chat was already open), `chatKind` (`one_to_one`, `group` or `unknown`; null when the chat was already open), ' +
    '`contentVerified` (true when other chats have the same name, so the latest messages told them apart; false when no other chat has this name; the same meaning when the chat was already open) and `lineVersion`. ' +
    'On failure the result is `{error: {code, cause?, lineVersion?}}`. `code` names the failing step. `cause` is the code of the lower step. ' +
    'Codes of the tool: `official_line_invalid_input`, `official_line_chat_type_invalid`, `official_line_no_primary_admin`, `official_line_target_not_found`, `official_line_title_mismatch`, ' +
    '`official_line_account_unverified`, `official_line_target_has_agent`, `official_line_permission_hidden`, `official_line_rate_limit_exceeded`, `official_line_cancelled` ' +
    '(the call was cancelled while it waited for an earlier call), `environment_check_*` (the official LINE client is not ready) and `chat_window_*` (the chat was not found or not confirmed). ' +
    'For `chat_window_same_name_open`: another chat with the same name is open in LINE. Ask the user to switch LINE to a different chat and try again. ' +
    'For any other `chat_window_*` code: tell the user. ' +
    'For `environment_check_main_window_not_found`: the LINE main window is closed and the app could not open it again. Tell the user: LINE 主視窗已關閉，請點系統匣的 LINE 圖示打開主視窗. ' +
    'A caller without permission gets the JSON-RPC error `SCOPE_DENIED`. ' +
    'The tool changes what the official LINE client shows. Only one call runs at a time, so a call waits for the earlier calls and can take some minutes. Use a long client timeout.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      chatType: { type: 'string', enum: [...ChatTypeSchema.options], description: '`chatType` of one row of `list_targets` for the Primary Admin account.' },
      chatId: { type: 'string', minLength: 1, maxLength: 256, description: '`chatId` of the same row.' },
      title: { type: 'string', minLength: 1, maxLength: OFFICIAL_LINE_FIND_CHAT_TITLE_MAX_CHARS, description: '`conversationTitle` of the same row. The tool refuses the call when it differs from the stored name of the chat.' },
    },
    required: ['chatType', 'chatId', 'title'],
  },
} as const;

/**
 * official_line_send: the tool text is all that an external agent has, so it names the source of the arguments, the permission levels, the
 * states, the rules of mentions and files, the waiting time and every code family.
 */
export const OFFICIAL_LINE_SEND_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_SEND_TOOL_NAME,
  description:
    'Sends text, mentions, images and files to one chat as the Primary Admin through the official LINE client on this computer. ' +
    'Take `chatType`, `chatId` and `title` from one row of `list_targets` (a row of the Primary Admin account; `title` is the `conversationTitle` of that row). ' +
    'A row with `role: "primary_admin"` is the chat with the Agent account: every item is `denied` with `official_line_target_has_agent`. ' +
    `Give 1 to ${OFFICIAL_LINE_SEND_MAX_ITEMS} \`items\`. A text item is \`{"type":"text","text":"..."}\` (1 to ${OFFICIAL_LINE_SEND_TEXT_MAX_CHARS} characters, one line, no control characters). ` +
    'A file item is `{"type":"file","path":"C:\\\\full\\\\path\\\\name.ext"}`. An image is a file item. ' +
    'Permission levels of the chat: `hidden` and `read` are refused (every item is `denied`). `confirm` waits for the user to approve in the desktop app, for up to 600 seconds. `auto` sends at once. ' +
    'The global stop switch refuses every item with `official_line_send_stopped`. ' +
    'States of an item: `sent`: the item is in the chat. `failed`: the item was not sent. `unknown`: the item may have been sent. ' +
    '`denied`: a check before the queue refused every item (permission level, stop switch, `official_line_account_unverified`, `official_line_target_has_agent`, or a chat that cannot be told apart from same-name chats: `official_line_target_not_found`). ' +
    'After the queue, a permission change refuses the item as `failed` with the permission code (`official_line_permission_hidden`, `official_line_permission_denied`, `official_line_send_stopped`, `official_line_permission_approval_required`). ' +
    '`rejected`: the user rejected the request. `expired`: nobody approved within 600 seconds. `skipped`: the item did not start. ' +
    'Do not send an `unknown` item again before the user has checked the chat. After a `failed` or `unknown` item, all later items are `skipped` with `official_line_send_queue_skipped`. ' +
    'An item that has an error of its own while it runs is `unknown` with `official_line_send_item_error`; an item that stops before it starts because the call was cancelled is `official_line_cancelled`. ' +
    'Items go out in order with a gap of 1 to 5 seconds. Only one send runs at a time, so a call can wait for earlier calls. ' +
    'An item that this tool sends is marked `officialLineSent` in the rows of `query_target_messages` and `query_target_messages_by_time`. Such a message is not a new message: it starts no schedule, rule, to-do or Agent job. ' +
    'An item that cannot get its mark is `failed` with `official_line_send_expectation_failed`; nothing is sent. ' +
    'No item starts after 1380 seconds since the call began: such an item is `skipped` with `official_line_call_deadline`. ' +
    'Text that waits unsent in the input box of the chat makes the item `failed` with `state_check_draft_present` (the lower steps can give `send_action_draft_present`, `clipboard_draft_present` or `file_dialog_draft_present`); nothing is sent and the draft stays. ' +
    'When other chats have the same name, one call sends one item. The later items are `skipped` with `official_line_same_name_single_item`. Call again for them. ' +
    'Mentions: in a text item of a group, room, community or thread chat, write `@` and the member name as the chat history shows it (case does not matter). ' +
    'The `@name` becomes a LINE mention when exactly one member of the chat has that name. A name that two members share, your own name and text inside a code fence stay plain text. ' +
    'The app knows the members who wrote in the chat and the stored member list. LINE offers a member only at the start of the text or after a space, so the app adds a space before a mention that follows other text. ' +
    'If LINE does not offer the member, the item is `failed` with `send_action_mention_failed` and nothing is sent. `@All` is not supported. ' +
    'File rules: the path is a local absolute path. `.jpg`, `.jpeg`, `.png` and `.gif` files up to 20 MB go as images. Other files go up to 100 MB. Program and script files (for example `.exe`, `.bat`, `.js`) are refused. ' +
    'A file that fails the check is `failed` with `official_line_send_file_invalid`, `official_line_send_file_too_large`, `official_line_send_file_blocked` or `official_line_send_file_protected` (a file inside the App data or install folders). ' +
    'The result is `{results: [{index, state, code?, cause?}]}` with one entry for each item, in order. `code` names the failing step and `cause` keeps the code of the lower step. ' +
    'When the send log cannot be written, the result is `{error: {code: "official_line_send_log_write_failed", cause?, results}}`: `results` still has the real state of every item. ' +
    'When the call stops before any item, the result is `{error: {code, cause?}}` with one of: `official_line_invalid_input`, `official_line_rate_limit_exceeded`, `official_line_chat_type_invalid`, ' +
    '`official_line_no_primary_admin`, `official_line_target_not_found` (the chat is not stored), `official_line_title_mismatch`. ' +
    'A caller without permission gets the JSON-RPC error `SCOPE_DENIED`. A subagent of a built-in Claude job is refused by the hook of the job. ' +
    'The tool changes what the official LINE client shows and sends real messages. A call can take up to 1500 seconds on the server. Use a client timeout of 1500 seconds or more. ' +
    'After a client timeout the states of the items are not known: do not send the items again. Read the chat with `query_target_messages` to see what arrived.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      chatType: { type: 'string', enum: [...ChatTypeSchema.options], description: '`chatType` of one row of `list_targets` for the Primary Admin account.' },
      chatId: { type: 'string', minLength: 1, maxLength: 256, description: '`chatId` of the same row.' },
      title: { type: 'string', minLength: 1, maxLength: OFFICIAL_LINE_FIND_CHAT_TITLE_MAX_CHARS, description: '`conversationTitle` of the same row. The tool refuses the call when it differs from the stored name of the chat.' },
      items: {
        type: 'array', minItems: 1, maxItems: OFFICIAL_LINE_SEND_MAX_ITEMS,
        description: 'The items in sending order. A text item or a file item (an image is a file item).',
        items: {
          oneOf: [
            {
              type: 'object', additionalProperties: false, required: ['type', 'text'],
              properties: { type: { type: 'string', const: 'text' },
                text: { type: 'string', minLength: 1, maxLength: OFFICIAL_LINE_SEND_TEXT_MAX_CHARS, description: 'One line of text. `@name` makes a mention in a group, room, community or thread chat.' } },
            },
            {
              type: 'object', additionalProperties: false, required: ['type', 'path'],
              properties: { type: { type: 'string', const: 'file' },
                path: { type: 'string', minLength: 1, maxLength: OFFICIAL_LINE_SEND_PATH_MAX_CHARS, description: 'Local absolute path of the file or image.' } },
            },
          ],
        },
      },
    },
    required: ['chatType', 'chatId', 'title', 'items'],
  },
} as const;

/**
 * official_line_delete_message: port of the tool delete_message of LineBridge. The tool text is all that an external agent has, so it names the
 * source of the arguments, the refusals, the waiting time, the result fields and the codes.
 */
export const OFFICIAL_LINE_DELETE_MESSAGE_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME,
  description:
    'Deletes one text message of a LINE community (OpenChat) for all members, as the Primary Admin through the official LINE client on this computer. ' +
    'The Primary Admin must have the right to delete the message (for example as an administrator of the community). ' +
    'Take `chatType` (only `community`), `chatId` and `title` from one row of `list_targets` (a row of the Primary Admin account; `title` is the `conversationTitle` of that row), ' +
    'and `messageId` from `query_target_messages`. ' +
    'Only a text message that is not recalled can be deleted. A message whose text the app cannot match on screen is refused with `official_line_delete_message_not_text`. A chat that has no message with this id in its newest 1000 stored messages is refused with `official_line_delete_message_not_found`. ' +
    'Permission levels of the chat: `hidden` and `read` are refused (`denied`). `confirm` waits for the user to approve in the desktop app, for up to 600 seconds; the approval card shows the sender and the text of the message. `auto` deletes at once. ' +
    'The global stop switch refuses the call with `official_line_send_stopped`. ' +
    'The result is `{ok: true, result: "deleted"}` when the deletion was confirmed in the official LINE client. The deletion is a one-shot action: the app does not check the result afterwards, and `query_target_messages` can still list the message. Do not call the tool again for the same message. ' +
    'Otherwise the result is `{ok: false, state, code, cause?}`. `state`: `failed`: nothing was deleted. `unknown`: the message may have been deleted; do not call the tool again, and tell the user. ' +
    '`denied`: a check before the queue refused the call (permission level, stop switch, `official_line_account_unverified`, `official_line_delete_message_not_found`, `official_line_delete_message_not_text`, or a chat that cannot be told apart from same-name chats: `official_line_target_not_found`). ' +
    '`rejected`: the user rejected the request. `expired`: nobody approved within 600 seconds (`official_line_approval_expired`), or the call was cancelled while it waited for the approval (`official_line_approval_cancelled`). `skipped`: the delete did not start (`official_line_cancelled`, or `official_line_call_deadline` after 1380 seconds since the call began). ' +
    'After the queue, a permission change refuses the call as `failed` with the permission code (`official_line_permission_hidden`, `official_line_permission_denied`, `official_line_send_stopped`, `official_line_permission_approval_required`). ' +
    '`code` names the failing step and `cause` keeps the code of the lower step. The delete step gives `delete_action_failed` (nothing was deleted) or `delete_action_unknown` (the final confirm was pressed, or the answer is lost; the message may be deleted). ' +
    'A step that stopped with an error is `official_line_delete_item_error`; a failed database read is `official_line_delete_prepare_failed`. ' +
    'When the send log cannot be written, the result is `{ok: false, code: "official_line_send_log_write_failed", cause?, result: {state, code?, cause?}}`: `result` still has the real state of the call. ' +
    'When the call stops before the log, the result is `{ok: false, code, cause?}` without `state`, with one of: `official_line_invalid_input`, `official_line_delete_chat_type_unsupported` (the chat is not a community), `official_line_rate_limit_exceeded`, ' +
    '`official_line_chat_type_invalid`, `official_line_no_primary_admin`, `official_line_target_not_found` (the chat is not stored), `official_line_title_mismatch`. ' +
    'The delete and the send tools share one queue, so a call can wait for earlier calls. Finding the message in the chat search can take up to a minute. ' +
    'A caller without permission gets the JSON-RPC error `SCOPE_DENIED`. A subagent of a built-in Claude job is refused by the hook of the job. ' +
    'The tool changes what the official LINE client shows and deletes a real message for all members. This cannot be undone. ' +
    'A call can take up to 1500 seconds on the server. Use a client timeout of 1500 seconds or more. After a client timeout the state is not known: do not call the tool again, and tell the user.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: OFFICIAL_LINE_FIND_CHAT_TITLE_MAX_CHARS, description: '`conversationTitle` of the row of `list_targets`. The tool refuses the call when it differs from the stored name of the chat.' },
      chatType: { type: 'string', enum: [...ChatTypeSchema.options], description: '`chatType` of the row of `list_targets`. Only `community` can take a delete.' },
      chatId: { type: 'string', minLength: 1, maxLength: 256, description: '`chatId` of the same row.' },
      messageId: { type: 'string', minLength: 1, maxLength: 200, description: '`messageId` of the message from `query_target_messages`.' },
    },
    required: ['title', 'chatType', 'chatId', 'messageId'],
  },
} as const;
