/* No media, filesystem enumeration, registry, or device APIs. */
#include <windows.h>
#include <stdio.h>
int wmain(void) {
    wchar_t log[32768], exe[32768];
    if (!GetEnvironmentVariableW(L"ALPHADROP_PACKAGING_TEST_LOG", log, 32768)) return 90;
    GetModuleFileNameW(NULL, exe, 32768);
    FILE *f = _wfopen(log, L"wb");
    if (!f) return 91;
    wchar_t *values[] = {exe, GetCommandLineW()};
    for (int i=0; i<2; ++i) {
        char b[131072];
        int n=WideCharToMultiByte(CP_UTF8, 0, values[i], -1, b, sizeof b, NULL, NULL);
        if (!n) {fclose(f); return 92;}
        fwrite(b, 1, n-1, f); fputc('\n', f);
    }
    fclose(f);
    Sleep(1500);
    return 37;
}
