// 利用者に見せてよいメッセージを持つエラー
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
