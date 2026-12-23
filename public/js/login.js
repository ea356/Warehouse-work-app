import { api, runAction } from './common.js';

const form = document.querySelector('form');
form.addEventListener('submit', (event) => {
  event.preventDefault();
  runAction([form.querySelector('button')], async () => {
    await api('POST', '/auth/login', Object.fromEntries(new FormData(form)));
    location.replace('/');
  });
});
