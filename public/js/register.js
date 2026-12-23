import { api, runAction, showMessage } from './common.js';

const form = document.querySelector('form');
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const { passwordConfirm, ...input } = Object.fromEntries(new FormData(form));
  if (input.password !== passwordConfirm) {
    showMessage('確認用のパスワードが一致しません。');
    form.elements.passwordConfirm.focus();
    return;
  }
  runAction([form.querySelector('button')], async () => {
    const { message } = await api('POST', '/auth/register', input);
    form.reset();
    form.hidden = true;
    showMessage(message, 'success');
  });
});
