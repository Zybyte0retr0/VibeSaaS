#!/bin/sh
# Lançador do TalkByte no Linux (sh POSIX: roda em dash, ash/busybox e bash; sem systemd, D-Bus nem glibc-only no próprio script).
# Faz, antes de abrir o Electron, o que o Chromium não consegue explicar bem sozinho:
#   - escolhe X11 ou Wayland (TALKBYTE_OZONE=auto|x11|wayland|headless; padrão auto) e confere se o servidor existe;
#   - confere a sandbox do Chromium (SUID do chrome-sandbox ou user namespaces) e mostra como resolver.
#     A sandbox NUNCA é desligada aqui. Só vale --no-sandbox se a própria pessoa o digitar.
#   - --diagnostico: relatório sem janela (bibliotecas, glibc, servidor gráfico, sandbox, perfil, loopback).
# TALKBYTE_BIN aponta outro executável (usado pelos testes).
set -u

self=$0
while [ -h "$self" ]; do
  link=$(readlink "$self") || break
  case $link in /*) self=$link ;; *) self=$(dirname "$self")/$link ;; esac
done
dir=$(cd "$(dirname "$self")" && pwd)
bin=${TALKBYTE_BIN:-$dir/TalkByte}

say() { printf '%s\n' "$*" >&2; }
fail() {
  say "TalkByte: $1"
  shift
  for line in "$@"; do say "  $line"; done
  say "  Diagnóstico completo: $self --diagnostico"
  exit 1
}

if [ ! -x "$bin" ]; then
  fail "executável não encontrado: $bin" "O pacote parece incompleto. Extraia o .tar.gz de novo."
fi

has_arg() {
  want=$1
  shift
  for item in "$@"; do
    case $item in "$want"|"$want"=*) return 0 ;; esac
  done
  return 1
}

# Biblioteca carregada em tempo de execução (dlopen): o ldd não a lista e o Chromium aborta sem mensagem se faltar.
have_lib() {
  old=$IFS
  IFS=:
  for d in ${LD_LIBRARY_PATH:-} /lib /usr/lib /lib64 /usr/lib64 /lib/x86_64-linux-gnu /usr/lib/x86_64-linux-gnu /usr/local/lib; do
    [ -n "$d" ] && [ -e "$d/$1" ] && { IFS=$old; return 0; }
  done
  IFS=$old
  if command -v ldconfig >/dev/null 2>&1; then ldconfig -p 2>/dev/null | grep -q "$1" && return 0; fi
  return 1
}

# Bibliotecas ausentes: ldd só existe em sistemas com glibc; sem ele o Electron diz o que falta ao falhar.
missing_libs() {
  command -v ldd >/dev/null 2>&1 || return 0
  ldd "$bin" 2>&1 | sed -n 's/^[[:space:]]*\([^[:space:]]*\) => not found.*/\1/p'
}

if has_arg --diagnostico "$@" || has_arg --diagnostic "$@"; then
  missing=$(missing_libs)
  if [ -n "$missing" ]; then
    say "TalkByte · diagnóstico"
    say "FALHOU  bibliotecas do sistema ausentes (o Electron não abre sem elas):"
    printf '%s\n' "$missing" | while IFS= read -r lib; do say "          $lib"; done
    say "  Como resolver: instale os pacotes que fornecem essas bibliotecas."
    say "    Arch:   sudo pacman -S --needed nss gtk3 alsa-lib libx11 libxss libxtst libxkbcommon at-spi2-core cups libdrm mesa"
    say "    Debian: sudo apt install libnss3 libgtk-3-0 libgbm1 libasound2 libx11-xcb1 libxss1 libxtst6 libxkbcommon0 libatspi2.0-0 libcups2"
    say "  Se o sistema usa musl (Alpine) ou não tem glibc, o Electron oficial não roda; veja docs/TESTES_DESKTOP.md."
    exit 1
  fi
  if [ -f "$dir/resources/app/diagnostico.mjs" ]; then
    ELECTRON_RUN_AS_NODE=1 exec "$bin" "$dir/resources/app/diagnostico.mjs" "$@"
  fi
  fail "diagnostico.mjs ausente em $dir/resources/app"
fi

# Executar como root: o Chromium recusa sem --no-sandbox. Não oferecemos o atalho.
if [ "$(id -u)" = 0 ] && ! has_arg --no-sandbox "$@"; then
  fail "não abra o TalkByte como root." "Use uma conta comum: o Chromium só roda como root sem sandbox, e isso não é permitido aqui."
fi

# ---------- servidor gráfico ----------
choice=${TALKBYTE_OZONE:-auto}
x11_ok=0
wayland_ok=0
case ${DISPLAY:-} in
  '') ;;
  :[0-9]*)
    n=${DISPLAY#:}
    n=${n%%.*}
    if [ -S "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X11-unix/X$n" ]; then x11_ok=1; fi ;;
  *) x11_ok=1 ;; # host:N (rede) ou formato desconhecido: deixa o Chromium tentar
esac
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  case $WAYLAND_DISPLAY in
    /*) socket=$WAYLAND_DISPLAY ;;
    *) socket=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/$WAYLAND_DISPLAY ;;
  esac
  [ -S "$socket" ] && wayland_ok=1
fi

ozone_args=
if has_arg --ozone-platform "$@" || has_arg --ozone-platform-hint "$@"; then
  :
else
  case $choice in
    headless) ozone_args=--ozone-platform=headless ;;
    wayland)
      if [ $wayland_ok = 1 ]; then ozone_args=--ozone-platform=wayland
      elif [ $x11_ok = 1 ]; then
        say "TalkByte: TALKBYTE_OZONE=wayland, mas não há compositor Wayland acessível (WAYLAND_DISPLAY='${WAYLAND_DISPLAY:-}'). Usando X11."
        ozone_args=--ozone-platform=x11
      else
        fail "TALKBYTE_OZONE=wayland, mas não há compositor Wayland nem servidor X11." \
          "Inicie a sessão gráfica ou rode sob Xvfb: xvfb-run -a $self"
      fi ;;
    x11)
      if [ $x11_ok = 1 ]; then ozone_args=--ozone-platform=x11
      else fail "TALKBYTE_OZONE=x11, mas DISPLAY='${DISPLAY:-}' não aponta para um servidor X11 existente." \
        "Inicie o servidor X (startx) ou rode sob Xvfb: xvfb-run -a $self"
      fi ;;
    auto|'')
      if [ $wayland_ok = 1 ] && [ $x11_ok = 1 ]; then ozone_args=--ozone-platform-hint=auto
      elif [ $wayland_ok = 1 ]; then ozone_args=--ozone-platform=wayland
      elif [ $x11_ok = 1 ]; then ozone_args=--ozone-platform=x11
      else
        fail "nenhum servidor gráfico encontrado (DISPLAY='${DISPLAY:-}', WAYLAND_DISPLAY='${WAYLAND_DISPLAY:-}')." \
          "Abra o app de dentro da sessão gráfica (X11 ou Wayland)." \
          "Sem tela (teste): xvfb-run -a $self" \
          "Para forçar: TALKBYTE_OZONE=x11 ou TALKBYTE_OZONE=wayland."
      fi ;;
    *) fail "TALKBYTE_OZONE='$choice' é inválido." "Use auto, x11, wayland ou headless." ;;
  esac
fi

case $ozone_args in
  *x11*|*hint=auto*)
    if ! have_lib libX11-xcb.so.1; then
      fail "falta a biblioteca libX11-xcb.so.1 (o Chromium aborta sem ela ao usar X11)." \
        "Arch:   sudo pacman -S --needed libx11" \
        "Debian: sudo apt install libx11-xcb1"
    fi ;;
esac

# ---------- sandbox do Chromium ----------
if ! has_arg --no-sandbox "$@" && [ "$choice" != headless ]; then
  sb=$dir/chrome-sandbox
  suid=0
  if [ -u "$sb" ] && [ "$(stat -c %u "$sb" 2>/dev/null)" = 0 ]; then suid=1; fi
  if [ $suid = 0 ]; then
    reason=
    if [ -r /proc/sys/kernel/unprivileged_userns_clone ] && [ "$(cat /proc/sys/kernel/unprivileged_userns_clone)" = 0 ]; then
      reason="o kernel desativou user namespaces para contas comuns (kernel.unprivileged_userns_clone=0)"
    elif [ -r /proc/sys/user/max_user_namespaces ] && [ "$(cat /proc/sys/user/max_user_namespaces)" = 0 ]; then
      reason="o kernel não permite user namespaces (user.max_user_namespaces=0)"
    elif [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = 1 ]; then
      reason="o AppArmor restringe user namespaces (kernel.apparmor_restrict_unprivileged_userns=1)"
    elif command -v unshare >/dev/null 2>&1 && ! unshare -U true >/dev/null 2>&1; then
      reason="criar um user namespace falhou (unshare -U), por política do kernel, do contêiner ou do seccomp"
    fi
    if [ -n "$reason" ]; then
      fail "a sandbox do Chromium não pode iniciar: $reason, e o chrome-sandbox não tem SUID root." \
        "Escolha UMA das soluções (a sandbox continua ligada):" \
        "  1) dar SUID ao helper:  sudo chown root:root '$sb' && sudo chmod 4755 '$sb'" \
        "     (fica fora de home montada com nosuid; copie o app para /opt se for o caso)" \
        "  2) permitir user namespaces:  sudo sysctl -w kernel.unprivileged_userns_clone=1  (ou user.max_user_namespaces=15000)" \
        "     No Ubuntu 24.04+: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0" \
        "Este lançador não desliga a sandbox por conta própria."
    fi
  fi
fi

# /dev/shm indisponível derruba o Chromium (comum em contêineres e sistemas mínimos).
shm_args=
[ -w /dev/shm ] || shm_args=--disable-dev-shm-usage

# shellcheck disable=SC2086
exec "$bin" $ozone_args $shm_args "$@"
