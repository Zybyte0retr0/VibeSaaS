import type { ServerResponse } from 'node:http';

// Cabeçalhos de segurança de toda resposta (páginas, estáticos, erros, 403 do desktop). Ver docs/SECURITY_AUDIT.md.
// default-src 'none' é mais estrito que 'self': cada tipo usado é liberado só para a própria origem. Sem 'unsafe-inline':
// nenhum script ou estilo inline (testado em tests/security-headers.test.ts). img-src sem data: porque nenhuma página usa data: URI.
export const contentSecurityPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "font-src 'none'", "connect-src 'self'",
  "worker-src 'self'", "manifest-src 'self'", "media-src 'none'", "object-src 'none'", "frame-src 'none'",
  "form-action 'self'", "frame-ancestors 'none'", "base-uri 'none'"
].join('; ');

// clipboard-write fica na própria origem: botões "Copiar" (chaves, links e códigos).
export const permissionsPolicy = [
  'accelerometer=()', 'autoplay=()', 'bluetooth=()', 'camera=()', 'clipboard-write=(self)', 'display-capture=()', 'fullscreen=()',
  'geolocation=()', 'gyroscope=()', 'hid=()', 'magnetometer=()', 'microphone=()', 'midi=()', 'payment=()', 'serial=()', 'usb=()'
].join(', ');

// Só a página da ligação (call-routes.ts): microfone e reprodução do áudio remoto, na própria origem. Câmera e tela seguem negadas.
export const callPermissionsPolicy = permissionsPolicy
  .replace('microphone=()', 'microphone=(self)').replace('autoplay=()', 'autoplay=(self)');

export function applySecurityHeaders(res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // same-origin (não no-referrer): formulários nativos precisam manter o Origin same-origin para a validação de CSRF.
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', contentSecurityPolicy);
  res.setHeader('Permissions-Policy', permissionsPolicy);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
}

/** Com origem pública https o cookie ganha o prefixo __Host- (Secure, Path=/, sem Domain). Em loopback http não existe prefixo. */
export function sessionCookieName(secure: boolean) {
  return secure ? '__Host-tb_session' : 'tb_session';
}
