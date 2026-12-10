import { HERMES_TOOLSET_LIMIT, HERMES_TOOLSET_NAME_PATTERN } from '@line-agent/contracts';
import type { HermesToolPolicyInvalidReason, IpcRequest, IpcResult, UserToolPolicyEntry } from '@line-agent/contracts';
import type { UserToolPolicyRepository, UserToolPolicyRow } from '@line-agent/database';
import { HERMES_TOOL_POLICY_INVALID_CODES } from '../../services/hermes-tool-policy.js';

const USER_TOOLS_REQUEST_TYPE_LIST = [
  'listUserToolPolicies', 'setUserToolPolicyForUser', 'deleteUserToolPolicyForUser',
] as const;

/** The request types that the user tools handler serves. */
export const USER_TOOLS_REQUEST_TYPES: ReadonlySet<string> = new Set<string>(USER_TOOLS_REQUEST_TYPE_LIST);

export type UserToolsRequest = Extract<IpcRequest, { type: typeof USER_TOOLS_REQUEST_TYPE_LIST[number] }>;

export function isUserToolsRequest(request: IpcRequest): request is UserToolsRequest {
  return USER_TOOLS_REQUEST_TYPES.has(request.type);
}

/** The largest MID the admin page accepts. The schema bounds the payload to the same value; the handler re-checks it. */
const USER_TOOL_MID_MAX = 512;

/** The fixed code of a rejected MID. The diagnostic carries no caller text, only this code. */
export const USER_TOOL_POLICY_MID_INVALID_CODE = 'USER_TOOL_POLICY_MID_INVALID';

/**
 * The validation of one user's stored toolsets column, the same rules resolveHermesToolPolicy applies to the
 * global policy row. A user row whose list is unusable makes every dispatch of that user fall back to the
 * global policy, so the admin page shows the fixed reason instead of the stored content.
 */
export function userToolsetsInvalidReason(toolsets: unknown): HermesToolPolicyInvalidReason | undefined {
  if (!Array.isArray(toolsets)) return 'shape';
  if (toolsets.length === 0) return 'empty';
  if (toolsets.length > HERMES_TOOLSET_LIMIT) return 'limit';
  if (toolsets.some((name) => typeof name !== 'string' || !HERMES_TOOLSET_NAME_PATTERN.test(name))) return 'name';
  return undefined;
}

/** One registry row for the wire. The toolsets stay unknown; only the fixed reason is added when the row is unusable. */
function toEntry(row: UserToolPolicyRow): UserToolPolicyEntry {
  const invalid = userToolsetsInvalidReason(row.toolsets);
  return {
    mid: row.mid,
    displayName: row.displayName,
    toolsets: row.toolsets,
    ...(invalid ? { invalid } : {}),
    firstSeen: row.firstSeen.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The repository surface the handler uses: the stage 7a registry (user_tool_policies). */
export interface UserToolsDispatchDeps {
  userToolPolicies: Pick<UserToolPolicyRepository, 'listUserToolPolicies' | 'setUserToolPolicy' | 'deleteUserToolPolicy'>;
  failure: (requestId: string, code: string, message: string, retryable?: boolean) => IpcResult;
}

/**
 * Serve one per-user whitelist admin request (stage 7b). Validation happens before any write: a bad list is a
 * domain error and never reaches the registry, because a stored bad row would make every dispatch of that user
 * fall back to the global policy. The list is sorted by the last update, newest first, on the wire.
 */
export async function handleUserToolsRequest(request: UserToolsRequest, deps: UserToolsDispatchDeps): Promise<IpcResult> {
  const { userToolPolicies, failure } = deps;
  const requestId = request.requestId;
  if (request.type === 'listUserToolPolicies') {
    const rows = await userToolPolicies.listUserToolPolicies();
    const policies = [...rows]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map(toEntry);
    return { type: request.type, requestId, ok: true, policies };
  }
  if (request.type === 'setUserToolPolicyForUser') {
    const mid = request.mid.trim();
    if (mid.length === 0 || mid.length > USER_TOOL_MID_MAX) return failure(requestId, USER_TOOL_POLICY_MID_INVALID_CODE, 'The user MID must not be empty and must not exceed 512 characters.');
    const toolsets = request.toolsets;
    if (toolsets.length === 0) return failure(requestId, HERMES_TOOL_POLICY_INVALID_CODES.empty, 'The user tool whitelist must not be empty.');
    if (toolsets.length > HERMES_TOOLSET_LIMIT) return failure(requestId, HERMES_TOOL_POLICY_INVALID_CODES.limit, `The user tool whitelist has at most ${HERMES_TOOLSET_LIMIT} names.`);
    if (toolsets.some((name) => !HERMES_TOOLSET_NAME_PATTERN.test(name))) return failure(requestId, HERMES_TOOL_POLICY_INVALID_CODES.name, 'Every user toolset name must start with a lowercase letter and use only lowercase letters, digits, dashes or underscores.');
    await userToolPolicies.setUserToolPolicy(mid, toolsets);
    return { type: request.type, requestId, ok: true, mid, toolsets: [...toolsets] };
  }
  if (request.type === 'deleteUserToolPolicyForUser') {
    const mid = request.mid.trim();
    if (mid.length === 0 || mid.length > USER_TOOL_MID_MAX) return failure(requestId, USER_TOOL_POLICY_MID_INVALID_CODE, 'The user MID must not be empty and must not exceed 512 characters.');
    const removed = await userToolPolicies.deleteUserToolPolicy(mid);
    return { type: request.type, requestId, ok: true, mid, removed };
  }
  // The guard makes this line unreachable.
  throw new Error('Unreachable: unknown user tools request type');
}