import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDesktopAlerts, desktopAlertText } from '../apps/web/src/desktop-alerts.ts';

const id = '00000000-0000-4000-8000-000000000001';
const origin = 'http://127.0.0.1:41234';

test('A4 6/8: só a janela confiável na origem local gera um alerta fixo por aviso', () => {
  const shown: string[] = [];
  let clock = 0;
  let open = true;
  const alerts = createDesktopAlerts({
    trusted: () => open ? { id: 1, origin } : undefined,
    show: notice => { shown.push(notice); return true; },
    now: () => clock, perMinute: 3
  });
  const from = (sender: number, url: string, notice: unknown = id, mainFrame = true) =>
    alerts.handle({ sender, mainFrame, url, id: notice });

  assert.equal(from(2, origin + '/notices'), false, 'segunda janela');
  assert.equal(from(1, 'http://127.0.0.1:9/notices'), false, 'outra porta');
  assert.equal(from(1, 'https://evil.test/notices'), false, 'origem externa');
  assert.equal(from(1, 'data:text/html,x'), false, 'tela inicial');
  assert.equal(from(1, origin + '/notices', id, false), false, 'subquadro');
  assert.equal(from(1, origin + '/notices', 'Mensagem privada da conversa'), false, 'texto em vez de id');
  assert.equal(from(1, origin + '/notices', { id }), false, 'objeto');
  assert.deepEqual(shown, []);

  assert.equal(from(1, origin + '/notices'), true);
  assert.equal(from(1, origin + '/agent?x=1', id.toUpperCase()), false, 'mesmo aviso em outra aba');
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000002'), true);
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000003'), true);
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000004'), false, 'limite por minuto');
  clock += 60_001;
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000004'), true);

  open = false;
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000005'), false, 'janela fechada');
  open = true;
  alerts.close();
  assert.equal(from(1, origin + '/', '00000000-0000-4000-8000-000000000006'), false, 'aplicativo encerrando');
  assert.equal(shown.length, 4);
  assert.equal(desktopAlertText, 'Há um novo aviso das IAs');
});

test('A4 6/8: sem suporte nativo o aviso não é marcado e pode tentar de novo', () => {
  let supported = false;
  const alerts = createDesktopAlerts({ trusted: () => ({ id: 7, origin }), show: () => supported });
  const request = { sender: 7, mainFrame: true, url: origin + '/notices', id };
  assert.equal(alerts.handle(request), false);
  supported = true;
  assert.equal(alerts.handle(request), true);
  assert.equal(alerts.handle(request), false);
});
