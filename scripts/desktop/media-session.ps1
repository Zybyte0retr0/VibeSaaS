# Sessão de mídia do Windows (GlobalSystemMediaTransportControls) e volume da sessão de áudio do PRÓPRIO app.
# Nunca mexe no volume geral do sistema. Entradas de listas fechadas. Saída JSON; qualquer falha encerra com erro.
# Filtros por substring/nome de processo e o C# abaixo estão a confirmar no teste real.
# Modo servidor: lê uma linha JSON por pedido no stdin ({"id":n,"action":...,"provider":...}) e responde uma linha JSON por
# pedido no stdout. Add-Type e WinRT carregam uma vez; ao terminar imprime {"ready":true}. Ação e serviço são conferidos
# contra listas fechadas; nenhuma outra entrada é usada.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$actions = @('status', 'playpause', 'next', 'previous', 'volumeUp', 'volumeDown', 'rateUp', 'rateDown')
$services = @{ 'spotify' = 'Spotify'; 'apple-music' = 'AppleMusic' }
$maxLine = 16384

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class AppVolume {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { int NotImpl1(); [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { [PreserveSig] int Activate(ref Guid id, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    int NotImpl1(); int NotImpl2();
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
  }
  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    int NotImpl0(); int NotImpl1(); int NotImpl2(); int NotImpl3(); int NotImpl4(); int NotImpl5(); int NotImpl6(); int NotImpl7(); int NotImpl8();
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out uint pid);
  }
  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float level, ref Guid context);
    [PreserveSig] int GetMasterVolume(out float level);
  }
  // Devolve o volume (0..1) da sessão do processo informado depois de somar delta (0 só lê). -1 se não houver sessão.
  public static float Adjust(string processName, float delta) {
    IMMDevice device;
    ((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDefaultAudioEndpoint(0, 1, out device);
    Guid iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
    object o; device.Activate(ref iid, 23, IntPtr.Zero, out o);
    IAudioSessionEnumerator sessions; ((IAudioSessionManager2)o).GetSessionEnumerator(out sessions);
    int count; sessions.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IAudioSessionControl2 control; sessions.GetSession(i, out control);
      uint pid; control.GetProcessId(out pid);
      string name;
      try { name = Process.GetProcessById((int)pid).ProcessName; } catch { continue; }
      if (!string.Equals(name, processName, StringComparison.OrdinalIgnoreCase)) continue;
      ISimpleAudioVolume volume = (ISimpleAudioVolume)control;
      float level; volume.GetMasterVolume(out level);
      if (delta != 0f) {
        level = Math.Max(0f, Math.Min(1f, (float)Math.Round(level + delta, 2)));
        Guid empty = Guid.Empty; volume.SetMasterVolume(level, ref empty);
      }
      return level;
    }
    return -1f;
  }
}
'@

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

function Handle([string]$Action, [string]$Service) {
  $match = $services[$Service]
  $processName = $services[$Service]
  $session = $manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -like ('*' + $match + '*') } | Select-Object -First 1
  if (-not $session) { return @{ state = 'none' } }
  $delta = 0
  switch ($Action) {
    'playpause' { $null = Await ($session.TryTogglePlayPauseAsync()) ([bool]) }
    'next' { $null = Await ($session.TrySkipNextAsync()) ([bool]) }
    'previous' { $null = Await ($session.TrySkipPreviousAsync()) ([bool]) }
    'volumeUp' { $delta = 0.1 }
    'volumeDown' { $delta = -0.1 }
  }
  $level = [AppVolume]::Adjust($processName, [single]$delta)
  $info = $session.GetPlaybackInfo()
  $steps = @(0.75, 1.0, 1.25, 1.5)
  $rateEnabled = [bool]$info.Controls.IsPlaybackRateEnabled
  $rate = 1.0
  if ($info.PlaybackRate) { $rate = [double]$info.PlaybackRate }
  if ($rateEnabled -and ($Action -eq 'rateUp' -or $Action -eq 'rateDown')) {
    $target = if ($Action -eq 'rateUp') { $steps | Where-Object { $_ -gt ($rate + 0.001) } | Select-Object -First 1 }
              else { $steps | Where-Object { $_ -lt ($rate - 0.001) } | Select-Object -Last 1 }
    if ($null -ne $target) { $null = Await ($session.TryChangePlaybackRateAsync([double]$target)) ([bool]); $rate = [double]$target }
  }
  $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $names = @{ 4 = 'Playing'; 5 = 'Paused' }
  $state = $names[[int]$info.PlaybackStatus]
  if (-not $state) { $state = 'Stopped' }
  $artists = @()
  if ($props.Artist) { $artists = @([string]$props.Artist) }
  $out = @{ state = 'ok'; playback = $state; title = [string]$props.Title; artists = $artists
    rateEnabled = $rateEnabled; rate = $rate; minRate = 0.75; maxRate = 1.5 }
  if ($level -ge 0) { $out.volume = [math]::Round($level * 100) }
  return $out
}

function Send($object) {
  [Console]::Out.WriteLine(($object | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

Send @{ ready = $true }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = 0
  try {
    if ($line.Length -gt $maxLine) { throw 'long' }
    $request = $line | ConvertFrom-Json
    $id = [int]$request.id
    $action = [string]$request.action
    $service = [string]$request.provider
    if (($actions -cnotcontains $action) -or -not $services.ContainsKey($service)) { throw 'invalid' }
    $result = Handle $action $service
    $result.id = $id
    Send $result
  } catch {
    Send @{ id = $id; state = 'error' }
  }
}
