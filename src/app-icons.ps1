$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AppIcons {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern uint PrivateExtractIcons(string path,int index,int cx,int cy,out IntPtr icon,out uint id,uint count,uint flags);
  [DllImport("user32.dll")]
  public static extern bool DestroyIcon(IntPtr icon);
}
"@
$rows = foreach($entry in ($env:RITA_EXES | ConvertFrom-Json)) {
    $data = ''
    $version = ''
    $handle = [IntPtr]::Zero
    $id = [uint32]0
    $bmp = $icon = $stream = $null
    try {
        $version = (Get-Item -LiteralPath $entry.path).VersionInfo.ProductVersion
        $count = [AppIcons]::PrivateExtractIcons($entry.icon,0,64,64,[ref]$handle,[ref]$id,1,0)
        if ($count -eq 1 -and $handle -ne [IntPtr]::Zero) {
            $icon = [System.Drawing.Icon]::FromHandle($handle)
            $bmp = $icon.ToBitmap()
            $stream = New-Object System.IO.MemoryStream
            $bmp.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
            $data = [Convert]::ToBase64String($stream.ToArray())
        }
    } catch {} finally {
        foreach ($obj in @($stream,$bmp,$icon)) { if($obj){$obj.Dispose()} }
        if ($handle -ne [IntPtr]::Zero){[void][AppIcons]::DestroyIcon($handle)}
    }
    [PSCustomObject]@{version=$version;data=$data}
}
ConvertTo-Json -InputObject @($rows) -Compress
