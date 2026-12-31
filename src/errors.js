export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const fail = (status, code, message, extra) => {
  throw new HttpError(status, code, message, extra);
};

export function errorBody(err) {
  const error = { code: err.code, message: err.message };
  if (err.extra.fields) error.fields = err.extra.fields;
  if (err.extra.current) error.current = err.extra.current;
  return { error };
}
