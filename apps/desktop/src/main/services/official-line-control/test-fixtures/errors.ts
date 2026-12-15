// A fake error that a test double throws (it has a Node-style code, to check that the code of the layer below stays in cause).
export function fakeCodedError(code?: string): Error {
  const error = new Error('fake'); // codeless-error-ok: test double; the code is added below when a test asks for it.
  return code === undefined ? error : Object.assign(error, { code });
}
