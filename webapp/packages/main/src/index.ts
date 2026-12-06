import {app, dialog} from 'electron';

app.whenReady().then(() => {
  dialog.showErrorBox(
    'Legacy ALAS launcher retired',
    'Open start-control.vbs in your ALAS installation, then open http://127.0.0.1:22267/dashboard/ in your browser.',
  );
  app.quit();
});
