// F3〈刪除訊息〉：delete_message 在 UIA 模組內的純函式（代碼對應、搜尋字、預期 Name、相鄰訊息）。只用假資料，只比對輸入→輸出。
import { describe, expect, it } from 'vitest';
import { deleteActionCode, deleteNeighborNames, deleteSearchQuery, listedMessageNames } from '../index.js';
import {
  DELETE_ACTION_CODE_CASES,
  DELETE_NAME_FORMAT,
  LISTED_NAME_CASES,
  NEIGHBOR_CASES,
  DELETE_SEARCH_QUERY_CASES,
} from '../test-fixtures/delete-message-data.js';

describe('delete_message', () => {
  it.each(DELETE_ACTION_CODE_CASES)('maps %s', (cause, expected) => {
    expect(deleteActionCode(cause)).toEqual(expected);
  });

  it.each(DELETE_SEARCH_QUERY_CASES)('search query for %j (max %d)', (text, maxChars, expected) => {
    expect(deleteSearchQuery(text, maxChars)).toEqual(expected);
  });

  it.each(LISTED_NAME_CASES)('expected names for %j', (message, expected) => {
    expect(listedMessageNames(message, DELETE_NAME_FORMAT)).toEqual(expected);
  });

  it.each(NEIGHBOR_CASES)('neighbor names %#', (messages, index, expected) => {
    expect(deleteNeighborNames(messages, index, DELETE_NAME_FORMAT)).toEqual(expected);
  });
});
