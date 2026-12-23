param([int]$Launcher)
$ErrorActionPreference='Stop'
# Only sample the native playback child of the isolated test process; no captures are stored.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class VideoSurface {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr h, IntPtr other);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(long point);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h,IntPtr dc);
    [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc,int x,int y);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    public static int Test(IntPtr parent) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (parent==IntPtr.Zero) return -1;
        var child=FindWindowEx(parent,IntPtr.Zero,"Static","AlphaDrop Playback");
        Rect r;
        if (child==IntPtr.Zero || !IsWindowVisible(child) || !GetWindowRect(child,out r)) return -2;
        int w=r.R-r.L,h=r.B-r.T;
        Console.WriteLine("Native surface "+w+" x "+h);
        int count=0;
        int visible=0;
        var rows=new string[8];
        var dc=GetDC(IntPtr.Zero);
        try {
            for (int i=1;i<16;i++) for(int j=2;j<8;j++) {
                int x=r.L+w*i/16, y=r.T+h*j/10;
                var hit=WindowFromPoint(((long)y<<32)|(uint)x);
                if (hit!=parent && !IsChild(parent,hit)) continue;
                visible++;
                var c=GetPixel(dc,x,y);
                int red=(int)(c&255),green=(int)((c>>8)&255),blue=(int)((c>>16)&255);
                rows[j]+= String.Format(" {0:x6}", c);
                if(Math.Max(red,Math.Max(green,blue))-Math.Min(red,Math.Min(green,blue))>110) count++;
            }
        } finally {ReleaseDC(IntPtr.Zero,dc);}
        Console.WriteLine("Test window visible at " + visible + " points");
        if(count<20) foreach(var row in rows)Console.WriteLine(row);
        return count;
    }
}
"@
$process=Get-Process -Id $Launcher
if($process.ProcessName -like '*-Portable') {
  $p=(Get-CimInstance Win32_Process -Filter "ParentProcessId=$Launcher AND Name='alphadrop.exe'").ProcessId
  $process=Get-Process -Id $p
}
if ($process.ProcessName -ne 'alphadrop'){throw 'Expected AlphaDrop test process'}
$count=[VideoSurface]::Test($process.MainWindowHandle)
"Colour samples: $count / 90"
if($count -lt 20){throw 'Native picture missing'}
