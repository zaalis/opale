// =====================================================================
//  Opale — native Windows shell (C++ + WebView2)
//  - One window per user: a second launch brings the first one forward.
//  - Attaches to an Opale server that is already running, or starts one
//    (opale-server.exe beside this exe, or Node on ..\server.js in a
//    development checkout) inside a Job Object so it stops with the window.
//  - The server picks its own port and publishes it in
//    %APPDATA%\Opale\instance.json; this shell reads it from there.
//  - Multi-window native manager, floating reference windows/notes &
//    transparent/click-through support, global hotkeys, clipboard monitor,
//    screen color picker, embedded HTTPS web panel, native dialogs.
// =====================================================================
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wrl.h>
#include "WebView2.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cwctype>
#include <iterator>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "shell32.lib")

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_CAPTION_COLOR
#define DWMWA_CAPTION_COLOR 35
#endif
#ifndef DWMWA_TEXT_COLOR
#define DWMWA_TEXT_COLOR 36
#endif
#ifndef MOD_NOREPEAT
#define MOD_NOREPEAT 0x4000
#endif

using namespace Microsoft::WRL;

static const wchar_t* WINDOW_CLASS      = L"OpaleWindow";
static const wchar_t* SUBWINDOW_CLASS   = L"OpaleSubWindow";
static const wchar_t* PICKER_CLASS      = L"OpaleColorPickerOverlay";
static const wchar_t* WINDOW_TITLE      = L"Opale";
static const wchar_t* INSTANCE_MUTEX    = L"Local\\OpaleDesktopShell";
static constexpr wchar_t PINTEREST_HOME[] = L"https://www.pinterest.com/";

enum GlobalHotkeyId {
    HK_FLOATING_NOTE = 1,
    HK_UNLOCK_ALL    = 2,
    HK_COLOR_PICK    = 3,
    HK_DROPZONE      = 4,
};

struct OpaleWindow {
    std::wstring id;
    std::wstring kind = L"main";
    std::wstring url;
    std::wstring title = L"Opale";
    HWND hwnd = nullptr;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> webview;
    bool isMain = false;
    bool frameless = false;
    bool topmost = false;
    bool clickThrough = false;
    bool transparentBg = false;
    bool skipTaskbar = false;
    double opacity = 1.0;
    double unlockX = 0.0;
    double unlockY = 0.0;
    double unlockW = 0.0;
    double unlockH = 0.0;
    bool unlockRegionValid = false;
    bool clickThroughInteractive = false;
    COLORREF frameColor = RGB(0xfb, 0xbf, 0x24);  // accent of the reference window frame
};

// Reference window frame, in DIPs: a tall top band that only moves the window,
// and thin sides / bottom that only resize it.
static const int PUREREF_TOP_BAND = 28;
static const int PUREREF_EDGE = 5;
static const int PUREREF_CORNER = 18;

static ComPtr<ICoreWebView2Environment> g_env;
static std::unordered_map<std::wstring, std::unique_ptr<OpaleWindow>> g_windows;
static HHOOK                            g_clickThroughMouseHook = nullptr;
static HWND                             g_mainHwnd = nullptr;
static int                              g_nextWindowSeq = 1;

// Main Pinterest side panel state
static ComPtr<ICoreWebView2Controller>  g_pinterestController;
static ComPtr<ICoreWebView2>            g_pinterest;
static HWND                             g_pinterestHost = nullptr;
static HWND                             g_pinterestDivider = nullptr;
static int                              g_pinterestWidth = 0;
static bool                             g_pinterestOpen = false;
static bool                             g_pinterestLoading = false;

// Embedded HTTPS WebPanel state (Phase 3 web pane)
static ComPtr<ICoreWebView2Controller>  g_webPanelController;
static ComPtr<ICoreWebView2>            g_webPanel;
static HWND                             g_webPanelHost = nullptr;
static RECT                             g_webPanelRect = { 0, 0, 0, 0 };
static bool                             g_webPanelVisible = false;
static bool                             g_webPanelLoading = false;
static std::wstring                     g_webPanelPendingUrl;

// Clipboard monitor state
static bool                             g_clipboardMonitor = false;
static DWORD                            g_lastClipboardSeq = 0;

// Server / job state
static HANDLE                           g_job = nullptr;
static std::wstring                     g_origin;   // http://127.0.0.1:<port>
static DWORD                            g_serverPid = 0;

// =====================================================================
//  UTF-8 / UTF-16 & Minimal JSON Parser / Serializer
// =====================================================================
static std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    int len = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (len <= 0) return {};
    std::wstring out(len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &out[0], len);
    return out;
}

static std::string WideToUtf8(const std::wstring& s) {
    if (s.empty()) return {};
    int len = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return {};
    std::string out(len, '\0');
    WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), &out[0], len, nullptr, nullptr);
    return out;
}

struct JsonValue {
    enum Type { Null, Bool, Number, String, Array, Object } type = Null;
    bool boolVal = false;
    double numVal = 0.0;
    std::string strVal;
    std::vector<JsonValue> arrVal;
    std::vector<std::pair<std::string, JsonValue>> objVal;

    const JsonValue* get(const char* key) const {
        if (type != Object) return nullptr;
        for (const auto& kv : objVal) {
            if (kv.first == key) return &kv.second;
        }
        return nullptr;
    }
    bool has(const char* key) const { return get(key) != nullptr; }
    std::string asString(const std::string& def = "") const { return type == String ? strVal : def; }
    std::wstring asWide(const std::wstring& def = L"") const { return type == String ? Utf8ToWide(strVal) : def; }
    bool asBool(bool def = false) const { return type == Bool ? boolVal : def; }
    double asDouble(double def = 0.0) const { return type == Number ? numVal : def; }
    int asInt(int def = 0) const { return type == Number ? (int)std::lround(numVal) : def; }
};

class JsonParser {
public:
    explicit JsonParser(const std::string& src) : s_(src), i_(0) {}
    bool parse(JsonValue& out) {
        skipWs();
        if (!parseValue(out)) return false;
        skipWs();
        return i_ == s_.size();
    }
private:
    const std::string& s_;
    size_t i_;

    void skipWs() {
        while (i_ < s_.size() && (s_[i_] == ' ' || s_[i_] == '\t' || s_[i_] == '\r' || s_[i_] == '\n')) ++i_;
    }
    bool consume(char c) {
        if (i_ < s_.size() && s_[i_] == c) { ++i_; return true; }
        return false;
    }
    static void appendUtf8(std::string& out, uint32_t cp) {
        if (cp <= 0x7F) {
            out.push_back((char)cp);
        } else if (cp <= 0x7FF) {
            out.push_back((char)(0xC0 | ((cp >> 6) & 0x1F)));
            out.push_back((char)(0x80 | (cp & 0x3F)));
        } else if (cp <= 0xFFFF) {
            out.push_back((char)(0xE0 | ((cp >> 12) & 0x0F)));
            out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back((char)(0x80 | (cp & 0x3F)));
        } else {
            out.push_back((char)(0xF0 | ((cp >> 18) & 0x07)));
            out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
            out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back((char)(0x80 | (cp & 0x3F)));
        }
    }
    bool parseHex4(uint32_t& out) {
        if (i_ + 4 > s_.size()) return false;
        uint32_t v = 0;
        for (int k = 0; k < 4; ++k) {
            char c = s_[i_++];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= (uint32_t)(c - '0');
            else if (c >= 'a' && c <= 'f') v |= (uint32_t)(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') v |= (uint32_t)(c - 'A' + 10);
            else return false;
        }
        out = v;
        return true;
    }
    bool parseString(std::string& out) {
        if (!consume('"')) return false;
        out.clear();
        while (i_ < s_.size()) {
            char c = s_[i_++];
            if (c == '"') return true;
            if (c == '\\') {
                if (i_ >= s_.size()) return false;
                char e = s_[i_++];
                switch (e) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    uint32_t cp = 0;
                    if (!parseHex4(cp)) return false;
                    if (cp >= 0xD800 && cp <= 0xDBFF && i_ + 2 <= s_.size() && s_[i_] == '\\' && s_[i_ + 1] == 'u') {
                        size_t save = i_;
                        i_ += 2;
                        uint32_t low = 0;
                        if (parseHex4(low) && low >= 0xDC00 && low <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                        } else {
                            i_ = save;
                        }
                    }
                    appendUtf8(out, cp);
                    break;
                }
                default: return false;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }
    bool parseNumber(double& out) {
        size_t start = i_;
        if (i_ < s_.size() && s_[i_] == '-') ++i_;
        if (i_ >= s_.size() || !((s_[i_] >= '0' && s_[i_] <= '9'))) return false;
        while (i_ < s_.size() && s_[i_] >= '0' && s_[i_] <= '9') ++i_;
        if (i_ < s_.size() && s_[i_] == '.') {
            ++i_;
            if (i_ >= s_.size() || s_[i_] < '0' || s_[i_] > '9') return false;
            while (i_ < s_.size() && s_[i_] >= '0' && s_[i_] <= '9') ++i_;
        }
        if (i_ < s_.size() && (s_[i_] == 'e' || s_[i_] == 'E')) {
            ++i_;
            if (i_ < s_.size() && (s_[i_] == '+' || s_[i_] == '-')) ++i_;
            if (i_ >= s_.size() || s_[i_] < '0' || s_[i_] > '9') return false;
            while (i_ < s_.size() && s_[i_] >= '0' && s_[i_] <= '9') ++i_;
        }
        std::string sub = s_.substr(start, i_ - start);
        char* endPtr = nullptr;
        out = std::strtod(sub.c_str(), &endPtr);
        return endPtr == sub.c_str() + sub.size();
    }
    bool parseValue(JsonValue& out) {
        skipWs();
        if (i_ >= s_.size()) return false;
        char c = s_[i_];
        if (c == '"') {
            out = JsonValue{};
            out.type = JsonValue::String;
            return parseString(out.strVal);
        }
        if (c == '{') {
            ++i_;
            out = JsonValue{};
            out.type = JsonValue::Object;
            skipWs();
            if (consume('}')) return true;
            while (true) {
                skipWs();
                std::string k;
                if (!parseString(k)) return false;
                skipWs();
                if (!consume(':')) return false;
                JsonValue v;
                if (!parseValue(v)) return false;
                out.objVal.emplace_back(std::move(k), std::move(v));
                skipWs();
                if (consume('}')) return true;
                if (!consume(',')) return false;
            }
        }
        if (c == '[') {
            ++i_;
            out = JsonValue{};
            out.type = JsonValue::Array;
            skipWs();
            if (consume(']')) return true;
            while (true) {
                JsonValue v;
                if (!parseValue(v)) return false;
                out.arrVal.push_back(std::move(v));
                skipWs();
                if (consume(']')) return true;
                if (!consume(',')) return false;
            }
        }
        if (s_.compare(i_, 4, "true") == 0) { i_ += 4; out = JsonValue{}; out.type = JsonValue::Bool; out.boolVal = true; return true; }
        if (s_.compare(i_, 5, "false") == 0) { i_ += 5; out = JsonValue{}; out.type = JsonValue::Bool; out.boolVal = false; return true; }
        if (s_.compare(i_, 4, "null") == 0) { i_ += 4; out = JsonValue{}; out.type = JsonValue::Null; return true; }
        if (c == '-' || (c >= '0' && c <= '9')) {
            out = JsonValue{};
            out.type = JsonValue::Number;
            return parseNumber(out.numVal);
        }
        return false;
    }
};

static std::string JsonEscapeUtf8(const std::string& s) {
    std::string out = "\"";
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
        case '"':  out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", (unsigned)c);
                out += buf;
            } else {
                out.push_back((char)c);
            }
        }
    }
    out.push_back('"');
    return out;
}

static std::string JsonEscapeWide(const std::wstring& w) {
    return JsonEscapeUtf8(WideToUtf8(w));
}

static std::string JsonSerialize(const JsonValue& v) {
    switch (v.type) {
    case JsonValue::Null:   return "null";
    case JsonValue::Bool:   return v.boolVal ? "true" : "false";
    case JsonValue::Number: {
        if (!std::isfinite(v.numVal)) return "null";
        double intPart = 0.0;
        if (std::modf(v.numVal, &intPart) == 0.0 && std::fabs(v.numVal) < 9e15) {
            return std::to_string((long long)intPart);
        }
        char buf[64];
        std::snprintf(buf, sizeof(buf), "%.15g", v.numVal);
        return buf;
    }
    case JsonValue::String: return JsonEscapeUtf8(v.strVal);
    case JsonValue::Array: {
        std::string out = "[";
        for (size_t i = 0; i < v.arrVal.size(); ++i) {
            if (i) out.push_back(',');
            out += JsonSerialize(v.arrVal[i]);
        }
        out.push_back(']');
        return out;
    }
    case JsonValue::Object: {
        std::string out = "{";
        for (size_t i = 0; i < v.objVal.size(); ++i) {
            if (i) out.push_back(',');
            out += JsonEscapeUtf8(v.objVal[i].first);
            out.push_back(':');
            out += JsonSerialize(v.objVal[i].second);
        }
        out.push_back('}');
        return out;
    }
    }
    return "null";
}

// Lookup helper supporting both top-level keys and nested `payload` object.
static const JsonValue* ReqParam(const JsonValue& req, const char* key) {
    if (const JsonValue* p = req.get("payload")) {
        if (p->type == JsonValue::Object) {
            if (const JsonValue* v = p->get(key)) return v;
        }
    }
    return req.get(key);
}

static std::string ReqIdField(const JsonValue& req) {
    const JsonValue* id = req.get("reqId");
    if (!id || id->type == JsonValue::Null) return "null";
    return JsonSerialize(*id);
}

// =====================================================================
//  Paths, Instance & Server Launcher (preserved from original shell)
// =====================================================================
static std::wstring ExePath() {
    wchar_t buf[MAX_PATH * 4];
    GetModuleFileNameW(nullptr, buf, (DWORD)(sizeof(buf) / sizeof(buf[0])));
    return buf;
}
static std::wstring DirOf(const std::wstring& p) {
    size_t pos = p.find_last_of(L"\\/");
    return pos == std::wstring::npos ? L"." : p.substr(0, pos);
}
static bool Exists(const std::wstring& p) {
    DWORD attrs = GetFileAttributesW(p.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}
static std::wstring EnvVar(const wchar_t* name) {
    wchar_t buf[MAX_PATH * 4] = {};
    DWORD n = GetEnvironmentVariableW(name, buf, (DWORD)(sizeof(buf) / sizeof(buf[0])));
    return n ? std::wstring(buf, n) : std::wstring();
}
static std::wstring KnownFolder(REFKNOWNFOLDERID id) {
    PWSTR raw = nullptr; std::wstring out;
    if (SUCCEEDED(SHGetKnownFolderPath(id, 0, nullptr, &raw))) { out = raw; CoTaskMemFree(raw); }
    return out;
}

static std::wstring OpaleHome() {
    std::wstring home = EnvVar(L"OPALE_HOME");
    if (home.empty()) home = KnownFolder(FOLDERID_RoamingAppData) + L"\\Opale";
    SHCreateDirectoryExW(nullptr, home.c_str(), nullptr);
    return home;
}
static std::wstring WebViewDataDir() {
    std::wstring dir = KnownFolder(FOLDERID_LocalAppData);
    if (dir.empty()) dir = DirOf(ExePath());
    dir += L"\\Opale\\WebView2";
    SHCreateDirectoryExW(nullptr, dir.c_str(), nullptr);
    return dir;
}

static std::string ReadSmallFile(const std::wstring& path) {
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (file == INVALID_HANDLE_VALUE) return {};
    std::string out; char buf[4096]; DWORD read = 0;
    while (out.size() < 64 * 1024 && ReadFile(file, buf, sizeof(buf), &read, nullptr) && read) out.append(buf, read);
    CloseHandle(file);
    return out;
}
static long JsonInt(const std::string& json, const char* name) {
    std::string key = std::string("\"") + name + "\"";
    size_t at = json.find(key);
    if (at == std::string::npos) return 0;
    at = json.find(':', at + key.size());
    if (at == std::string::npos) return 0;
    return strtol(json.c_str() + at + 1, nullptr, 10);
}

struct Instance { int port = 0; DWORD pid = 0; };
static Instance ReadInstance() {
    Instance inst;
    std::string json = ReadSmallFile(OpaleHome() + L"\\instance.json");
    long port = JsonInt(json, "port"), pid = JsonInt(json, "pid");
    if (port > 0 && port < 65536 && pid > 0) { inst.port = (int)port; inst.pid = (DWORD)pid; }
    return inst;
}
static bool ProcessAlive(DWORD pid) {
    HANDLE process = OpenProcess(SYNCHRONIZE, FALSE, pid);
    if (!process) return false;
    bool alive = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
    CloseHandle(process);
    return alive;
}
static bool PortOpen(int port) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return false;
    sockaddr_in addr = {};
    addr.sin_family = AF_INET;
    addr.sin_port = htons((u_short)port);
    InetPtonW(AF_INET, L"127.0.0.1", &addr.sin_addr);
    bool open = connect(s, (sockaddr*)&addr, sizeof(addr)) == 0;
    closesocket(s);
    return open;
}

static DWORD LaunchServer() {
    std::wstring self = ExePath(), dir = DirOf(self);
    std::wstring packaged = dir + L"\\opale-server.exe";
    std::wstring script = dir + L"\\..\\server.js";
    std::wstring exe, cmd;
    if (Exists(packaged)) { exe = packaged; cmd = L"\"" + packaged + L"\""; }
    else if (Exists(script)) {
        wchar_t node[MAX_PATH * 2] = {};
        if (!SearchPathW(nullptr, L"node.exe", nullptr, (DWORD)(sizeof(node) / sizeof(node[0])), node, nullptr)) return 0;
        exe = node; cmd = L"\"" + exe + L"\" \"" + script + L"\"";
    } else return 0;

    SetEnvironmentVariableW(L"OPALE_SHELL_EXE", self.c_str());
    SetEnvironmentVariableW(L"OPALE_SHELL_PID", std::to_wstring(GetCurrentProcessId()).c_str());

    g_job = CreateJobObjectW(nullptr, nullptr);
    if (g_job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = {};
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        SetInformationJobObject(g_job, JobObjectExtendedLimitInformation, &info, sizeof(info));
    }
    STARTUPINFOW si = { sizeof(si) };
    PROCESS_INFORMATION pi = {};
    if (!CreateProcessW(exe.c_str(), &cmd[0], nullptr, nullptr, FALSE, CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, dir.c_str(), &si, &pi)) return 0;
    if (g_job) AssignProcessToJobObject(g_job, pi.hProcess);
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return pi.dwProcessId;
}

static int ResolveServer() {
    Instance running = ReadInstance();
    if (running.port && ProcessAlive(running.pid) && PortOpen(running.port)) return running.port;
    DWORD child = LaunchServer();
    if (!child) return 0;
    g_serverPid = child;
    for (int waited = 0; waited < 25000; waited += 150) {
        Instance inst = ReadInstance();
        if (inst.pid == child && PortOpen(inst.port)) return inst.port;
        if (!ProcessAlive(child)) {
            if (inst.port && ProcessAlive(inst.pid) && PortOpen(inst.port)) return inst.port;
            return 0;
        }
        Sleep(150);
    }
    return 0;
}

static bool StartsWithI(const std::wstring& s, const wchar_t* prefix) {
    size_t len = wcslen(prefix);
    if (s.size() < len) return false;
    return _wcsnicmp(s.c_str(), prefix, len) == 0;
}
static bool IsAppUri(const std::wstring& uri) {
    return uri == g_origin || uri.rfind(g_origin + L"/", 0) == 0;
}
static bool IsHttpsUri(const std::wstring& uri) {
    return StartsWithI(uri, L"https://");
}
static void OpenExternally(const std::wstring& uri) {
    if (StartsWithI(uri, L"http://") || StartsWithI(uri, L"https://") || StartsWithI(uri, L"mailto:"))
        ShellExecuteW(nullptr, L"open", uri.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static std::wstring PlacementFile() { return OpaleHome() + L"\\window.bin"; }
static void SavePlacement(HWND hwnd) {
    WINDOWPLACEMENT placement = { sizeof(placement) };
    if (!GetWindowPlacement(hwnd, &placement)) return;
    HANDLE file = CreateFileW(PlacementFile().c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) return;
    DWORD written = 0;
    WriteFile(file, &placement, sizeof(placement), &written, nullptr);
    CloseHandle(file);
}
static bool RestorePlacement(HWND hwnd) {
    std::string raw = ReadSmallFile(PlacementFile());
    if (raw.size() != sizeof(WINDOWPLACEMENT)) return false;
    WINDOWPLACEMENT placement;
    memcpy(&placement, raw.data(), sizeof(placement));
    if (placement.length != sizeof(placement)) return false;
    if (placement.showCmd == SW_SHOWMINIMIZED || placement.showCmd == SW_HIDE) placement.showCmd = SW_SHOWNORMAL;
    return SetWindowPlacement(hwnd, &placement) != 0;
}

// =====================================================================
//  Window Registry Helpers & Messaging
// =====================================================================
static OpaleWindow* MainWindow() {
    auto it = g_windows.find(L"main");
    return it != g_windows.end() ? it->second.get() : nullptr;
}
static OpaleWindow* FindWindowByHwnd(HWND hwnd) {
    for (auto& kv : g_windows) {
        if (kv.second->hwnd == hwnd) return kv.second.get();
    }
    return nullptr;
}
static OpaleWindow* FindWindowByWebView(ICoreWebView2* view) {
    for (auto& kv : g_windows) {
        if (kv.second->webview.Get() == view) return kv.second.get();
    }
    return nullptr;
}

static void PostJsonToWebView(ICoreWebView2* view, const std::string& jsonUtf8) {
    if (!view) return;
    std::wstring w = Utf8ToWide(jsonUtf8);
    view->PostWebMessageAsJson(w.c_str());
}

static void EmitToMain(const std::string& jsonUtf8) {
    OpaleWindow* main = MainWindow();
    if (main && main->webview) PostJsonToWebView(main->webview.Get(), jsonUtf8);
}

static void EmitToAll(const std::string& jsonUtf8) {
    for (auto& kv : g_windows) {
        if (kv.second->webview) PostJsonToWebView(kv.second->webview.Get(), jsonUtf8);
    }
}

static void ReplyOk(ICoreWebView2* view, const std::string& reqId, const std::string& extraFields = "") {
    std::string json = "{\"reqId\":" + reqId + ",\"ok\":true";
    if (!extraFields.empty()) json += "," + extraFields;
    json += "}";
    PostJsonToWebView(view, json);
}

static bool ParseHexColor(const std::string& text, COLORREF& out) {
    if (text.size() != 7 || text[0] != '#') return false;
    for (size_t i = 1; i < text.size(); ++i)
        if (!isxdigit(static_cast<unsigned char>(text[i]))) return false;
    const unsigned long value = strtoul(text.c_str() + 1, nullptr, 16);
    out = RGB((value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF);
    return true;
}

static void ReplyError(ICoreWebView2* view, const std::string& reqId, const std::string& errorMsg) {
    std::string json = "{\"reqId\":" + reqId + ",\"ok\":false,\"error\":" + JsonEscapeUtf8(errorMsg) + "}";
    PostJsonToWebView(view, json);
}

// =====================================================================
//  Pinterest Side Panel & Embedded HTTPS WebPanel
// =====================================================================
static void ResizeMainWebViews(HWND hwnd);

static LRESULT CALLBACK PinterestDividerProc(HWND divider, UINT msg, WPARAM w, LPARAM l) {
    HWND parent = GetParent(divider);
    switch (msg) {
    case WM_SETCURSOR: SetCursor(LoadCursor(nullptr, IDC_SIZEWE)); return TRUE;
    case WM_LBUTTONDOWN: SetCapture(divider); return 0;
    case WM_MOUSEMOVE:
        if (GetCapture() == divider && (w & MK_LBUTTON)) {
            POINT p; GetCursorPos(&p); ScreenToClient(parent, &p);
            RECT r; GetClientRect(parent, &r);
            const int dpi = GetDpiForWindow(parent);
            const int minimum = std::min(static_cast<int>(r.right / 2), MulDiv(240, dpi, 96));
            const int maximum = std::max(minimum, static_cast<int>(r.right - MulDiv(200, dpi, 96)));
            g_pinterestWidth = std::clamp(static_cast<int>(r.right - p.x), minimum, maximum);
            ResizeMainWebViews(parent);
        }
        return 0;
    case WM_LBUTTONUP: if (GetCapture() == divider) ReleaseCapture(); return 0;
    }
    return DefWindowProcW(divider, msg, w, l);
}

static void ResizeWebPanel(HWND parent) {
    if (!g_webPanelHost || !g_webPanelController) return;
    RECT client;
    GetClientRect(parent, &client);
    if (!g_webPanelVisible) {
        ShowWindow(g_webPanelHost, SW_HIDE);
        g_webPanelController->put_IsVisible(FALSE);
        return;
    }
    int x = std::max(0L, static_cast<LONG>(g_webPanelRect.left));
    int y = std::max(0L, static_cast<LONG>(g_webPanelRect.top));
    int right = std::min(client.right, static_cast<LONG>(g_webPanelRect.right));
    int bottom = std::min(client.bottom, static_cast<LONG>(g_webPanelRect.bottom));
    int w = std::max(0, right - x);
    int h = std::max(0, bottom - y);
    if (w <= 0 || h <= 0) {
        ShowWindow(g_webPanelHost, SW_HIDE);
        g_webPanelController->put_IsVisible(FALSE);
        return;
    }
    MoveWindow(g_webPanelHost, x, y, w, h, TRUE);
    SetWindowPos(g_webPanelHost, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    ShowWindow(g_webPanelHost, SW_SHOWNA);
    RECT local = { 0, 0, w, h };
    g_webPanelController->put_Bounds(local);
    g_webPanelController->put_IsVisible(TRUE);
}

static void ResizeMainWebViews(HWND hwnd) {
    RECT content;
    GetClientRect(hwnd, &content);
    if (g_pinterestController && g_pinterestOpen) {
        RECT panel = content;
        const int dpi = GetDpiForWindow(hwnd);
        const int defaultWidth = std::min(content.right * 42 / 100, static_cast<LONG>(MulDiv(530, dpi, 96)));
        const int width = g_pinterestWidth ? std::min(g_pinterestWidth, static_cast<int>(std::max(1L, content.right - MulDiv(200, dpi, 96)))) : defaultWidth;
        const int dividerWidth = MulDiv(8, dpi, 96);
        panel.left = content.right - width;
        content.right = std::max(0L, panel.left - dividerWidth);
        if (g_pinterestDivider) MoveWindow(g_pinterestDivider, content.right, panel.top, panel.left - content.right, panel.bottom - panel.top, TRUE);
        MoveWindow(g_pinterestHost, panel.left, panel.top, panel.right - panel.left, panel.bottom - panel.top, TRUE);
        RECT local;
        GetClientRect(g_pinterestHost, &local);
        g_pinterestController->put_Bounds(local);
    }
    OpaleWindow* main = MainWindow();
    if (main && main->controller) main->controller->put_Bounds(content);
    ResizeWebPanel(hwnd);
}

static bool IsPinterestUri(const std::wstring& uri) {
    constexpr size_t hostStart = 8;
    if (uri.rfind(L"https://", 0) != 0) return false;
    const std::wstring host = uri.substr(hostStart, uri.find_first_of(L"/?#", hostStart) - hostStart);
    constexpr wchar_t suffix[] = L".pinterest.com";
    const size_t length = std::size(suffix) - 1;
    return host == L"pinterest.com" || (host.size() > length && host.compare(host.size() - length, length, suffix) == 0);
}

static bool IsGoogleSignInUri(const std::wstring& uri) {
    constexpr wchar_t origin[] = L"https://accounts.google.com";
    const size_t length = std::size(origin) - 1;
    return uri.compare(0, length, origin) == 0 &&
        (uri.size() == length || uri[length] == L'/' || uri[length] == L'?' || uri[length] == L'#');
}

static void SetPinterestOpen(HWND hwnd, bool open) {
    g_pinterestOpen = open;
    ResizeMainWebViews(hwnd);
    if (g_pinterestHost) ShowWindow(g_pinterestHost, open ? SW_SHOWNA : SW_HIDE);
    if (g_pinterestDivider) ShowWindow(g_pinterestDivider, open ? SW_SHOWNA : SW_HIDE);
    if (g_pinterestController) g_pinterestController->put_IsVisible(open);
    OpaleWindow* main = MainWindow();
    if (main && main->webview) main->webview->PostWebMessageAsString(open ? L"pinterest:open" : L"pinterest:closed");
}

static void PinterestFailed(HWND hwnd) {
    g_pinterestLoading = false;
    if (g_pinterestController) g_pinterestController->Close();
    g_pinterest.Reset();
    g_pinterestController.Reset();
    if (g_pinterestHost) DestroyWindow(g_pinterestHost);
    if (g_pinterestDivider) DestroyWindow(g_pinterestDivider);
    g_pinterestHost = nullptr;
    g_pinterestDivider = nullptr;
    SetPinterestOpen(hwnd, false);
    OpaleWindow* main = MainWindow();
    if (main && main->webview) main->webview->PostWebMessageAsString(L"pinterest:error");
}

static void HandlePinterestCommand(HWND hwnd, ICoreWebView2* sender, const std::wstring& command) {
    if (command == L"pinterest:state") {
        sender->PostWebMessageAsString(g_pinterestOpen ? L"pinterest:open" : L"pinterest:closed");
        return;
    }
    if (command == L"pinterest:close") {
        SetPinterestOpen(hwnd, false);
        return;
    }
    if (command != L"pinterest:toggle") {
        if (!g_pinterest || !g_pinterestOpen) return;
        if (command == L"pinterest:back") g_pinterest->GoBack();
        if (command == L"pinterest:home") g_pinterest->Navigate(PINTEREST_HOME);
        if (command == L"pinterest:reload") g_pinterest->Reload();
        return;
    }
    if (g_pinterestLoading) return;
    if (g_pinterestController) { SetPinterestOpen(hwnd, !g_pinterestOpen); return; }

    ComPtr<ICoreWebView2_2> view2;
    ComPtr<ICoreWebView2Environment> environment;
    ComPtr<ICoreWebView2Environment10> profiles;
    ComPtr<ICoreWebView2ControllerOptions> options;
    if (FAILED(sender->QueryInterface(IID_PPV_ARGS(&view2))) ||
        FAILED(view2->get_Environment(&environment)) || FAILED(environment.As(&profiles)) ||
        FAILED(profiles->CreateCoreWebView2ControllerOptions(&options)) ||
        FAILED(options->put_ProfileName(L"Pinterest"))) {
        PinterestFailed(hwnd);
        return;
    }

    g_pinterestHost = CreateWindowExW(0, L"STATIC", nullptr, WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
        0, 0, 0, 0, hwnd, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!g_pinterestHost) { PinterestFailed(hwnd); return; }
    WNDCLASSW dividerClass = {};
    dividerClass.lpfnWndProc = PinterestDividerProc;
    dividerClass.hInstance = GetModuleHandleW(nullptr);
    dividerClass.hCursor = LoadCursor(nullptr, IDC_SIZEWE);
    dividerClass.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_3DSHADOW + 1);
    dividerClass.lpszClassName = L"OpalePinterestDivider";
    RegisterClassW(&dividerClass);
    g_pinterestDivider = CreateWindowExW(0, dividerClass.lpszClassName, nullptr, WS_CHILD,
        0, 0, 0, 0, hwnd, nullptr, dividerClass.hInstance, nullptr);
    if (!g_pinterestDivider) { PinterestFailed(hwnd); return; }
    g_pinterestLoading = true;
    HRESULT started = profiles->CreateCoreWebView2ControllerWithOptions(g_pinterestHost, options.Get(),
        Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [hwnd](HRESULT result, ICoreWebView2Controller* controller) -> HRESULT {
                g_pinterestLoading = false;
                if (!IsWindow(hwnd)) { if (controller) controller->Close(); return S_OK; }
                if (FAILED(result) || !controller) { PinterestFailed(hwnd); return S_OK; }
                g_pinterestController = controller;
                controller->put_ZoomFactor(0.8);
                controller->put_IsVisible(FALSE);
                if (FAILED(controller->get_CoreWebView2(&g_pinterest))) { PinterestFailed(hwnd); return S_OK; }

                ComPtr<ICoreWebView2Settings> settings;
                if (SUCCEEDED(g_pinterest->get_Settings(&settings))) {
                    settings->put_IsWebMessageEnabled(FALSE);
                    settings->put_AreHostObjectsAllowed(FALSE);
                }
                EventRegistrationToken token{};
                g_pinterest->add_NavigationStarting(
                    Callback<ICoreWebView2NavigationStartingEventHandler>(
                        [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                            LPWSTR raw = nullptr;
                            if (SUCCEEDED(args->get_Uri(&raw)) && raw) {
                                const std::wstring url(raw);
                                CoTaskMemFree(raw);
                                if (!IsPinterestUri(url) && !IsGoogleSignInUri(url)) {
                                    args->put_Cancel(TRUE);
                                    BOOL userInitiated = FALSE;
                                    args->get_IsUserInitiated(&userInitiated);
                                    if (userInitiated && url.rfind(L"https://", 0) == 0) OpenExternally(url);
                                }
                            }
                            return S_OK;
                        }).Get(), &token);
                g_pinterest->add_NewWindowRequested(
                    Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                        [](ICoreWebView2* view, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                            BOOL userInitiated = FALSE;
                            args->get_IsUserInitiated(&userInitiated);
                            LPWSTR raw = nullptr;
                            if (SUCCEEDED(args->get_Uri(&raw)) && raw) {
                                const std::wstring url(raw);
                                CoTaskMemFree(raw);
                                if (IsGoogleSignInUri(url)) return S_OK;
                                args->put_Handled(TRUE);
                                if (userInitiated && IsPinterestUri(url)) view->Navigate(url.c_str());
                                else if (userInitiated && url.rfind(L"https://", 0) == 0) OpenExternally(url);
                            } else {
                                args->put_Handled(TRUE);
                            }
                            return S_OK;
                        }).Get(), &token);
                g_pinterest->add_PermissionRequested(
                    Callback<ICoreWebView2PermissionRequestedEventHandler>(
                        [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
                            return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
                        }).Get(), &token);

                g_pinterestLoading = true;
                HRESULT script = g_pinterest->AddScriptToExecuteOnDocumentCreated(LR"JS(
                    if (window.top === window && (location.hostname === 'pinterest.com' || location.hostname.endsWith('.pinterest.com'))) {
                        window.addEventListener('dragstart', (event) => {
                            const image = event.target.closest?.('img') || document.elementFromPoint(event.clientX, event.clientY)?.closest('img');
                            const source = image?.currentSrc || image?.src || '';
                            if (!/^https:\/\/i\.pinimg\.com\//i.test(source) || !event.dataTransfer) return;
                            event.stopImmediatePropagation();
                            event.dataTransfer.setData('text/uri-list', source);
                            event.dataTransfer.setData('text/plain', source);
                            event.dataTransfer.effectAllowed = 'copy';
                        }, true);
                    }
                )JS", Callback<ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>(
                    [hwnd](HRESULT result, LPCWSTR) -> HRESULT {
                        g_pinterestLoading = false;
                        if (!IsWindow(hwnd) || !g_pinterest) return S_OK;
                        if (FAILED(result) || FAILED(g_pinterest->Navigate(PINTEREST_HOME))) PinterestFailed(hwnd);
                        else SetPinterestOpen(hwnd, true);
                        return S_OK;
                    }).Get());
                if (FAILED(script)) PinterestFailed(hwnd);
                return S_OK;
            }).Get());
    if (FAILED(started)) PinterestFailed(hwnd);
}

static void CloseWebPanel() {
    g_webPanelLoading = false;
    g_webPanelVisible = false;
    g_webPanelPendingUrl.clear();
    if (g_webPanelController) g_webPanelController->Close();
    g_webPanel.Reset();
    g_webPanelController.Reset();
    if (g_webPanelHost) {
        DestroyWindow(g_webPanelHost);
        g_webPanelHost = nullptr;
    }
}

static void OpenOrUpdateWebPanel(ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    if (!g_mainHwnd || !IsWindow(g_mainHwnd)) {
        ReplyError(caller, reqId, "Fenêtre principale indisponible.");
        return;
    }
    const JsonValue* urlV = ReqParam(req, "url");
    std::wstring url = urlV ? urlV->asWide() : L"";
    if (!IsHttpsUri(url)) {
        ReplyError(caller, reqId, "Seules les URL https:// sont autorisées dans le panneau web.");
        return;
    }
    const JsonValue* bounds = ReqParam(req, "bounds");
    auto readCoord = [&](const char* k, int defVal) -> int {
        if (bounds && bounds->type == JsonValue::Object && bounds->has(k)) return bounds->get(k)->asInt(defVal);
        if (const JsonValue* v = ReqParam(req, k)) return v->asInt(defVal);
        return defVal;
    };
    int x = readCoord("x", 0);
    int y = readCoord("y", 0);
    int w = readCoord("w", 480);
    int h = readCoord("h", 600);
    g_webPanelRect = { x, y, x + std::max(0, w), y + std::max(0, h) };
    g_webPanelVisible = true;

    if (g_webPanelController && g_webPanel) {
        g_webPanel->Navigate(url.c_str());
        ResizeWebPanel(g_mainHwnd);
        ReplyOk(caller, reqId);
        return;
    }
    g_webPanelPendingUrl = url;
    if (g_webPanelLoading) {
        ReplyOk(caller, reqId);
        return;
    }

    ComPtr<ICoreWebView2Environment10> profiles;
    ComPtr<ICoreWebView2ControllerOptions> options;
    if (!g_env || FAILED(g_env.As(&profiles)) ||
        FAILED(profiles->CreateCoreWebView2ControllerOptions(&options)) ||
        FAILED(options->put_ProfileName(L"WebPanels"))) {
        ReplyError(caller, reqId, "Profil WebView2 WebPanels indisponible.");
        return;
    }

    if (!g_webPanelHost) {
        g_webPanelHost = CreateWindowExW(0, L"STATIC", nullptr, WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0, 0, 0, 0, g_mainHwnd, nullptr, GetModuleHandleW(nullptr), nullptr);
        if (!g_webPanelHost) {
            ReplyError(caller, reqId, "Impossible de créer l'hôte du panneau web.");
            return;
        }
    }

    g_webPanelLoading = true;
    std::wstring reqIdCopy = Utf8ToWide(reqId);
    HRESULT hr = profiles->CreateCoreWebView2ControllerWithOptions(g_webPanelHost, options.Get(),
        Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [callerPtr = ComPtr<ICoreWebView2>(caller), reqIdCopy](HRESULT result, ICoreWebView2Controller* controller) -> HRESULT {
                g_webPanelLoading = false;
                std::string rid = WideToUtf8(reqIdCopy);
                if (!g_mainHwnd || !IsWindow(g_mainHwnd) || !g_webPanelHost || !IsWindow(g_webPanelHost)) {
                    if (controller) controller->Close();
                    if (g_mainHwnd && IsWindow(g_mainHwnd) && callerPtr) {
                        ReplyError(callerPtr.Get(), rid, "Panneau web fermé.");
                    }
                    return S_OK;
                }
                if (FAILED(result) || !controller) {
                    CloseWebPanel();
                    ReplyError(callerPtr.Get(), rid, "Échec d'initialisation du panneau web.");
                    return S_OK;
                }
                g_webPanelController = controller;
                if (FAILED(controller->get_CoreWebView2(&g_webPanel))) {
                    CloseWebPanel();
                    ReplyError(callerPtr.Get(), rid, "WebView2 panneau web introuvable.");
                    return S_OK;
                }
                ComPtr<ICoreWebView2Settings> settings;
                if (SUCCEEDED(g_webPanel->get_Settings(&settings))) {
                    settings->put_IsWebMessageEnabled(FALSE);
                    settings->put_AreHostObjectsAllowed(FALSE);
                }
                EventRegistrationToken token{};
                g_webPanel->add_NavigationStarting(
                    Callback<ICoreWebView2NavigationStartingEventHandler>(
                        [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                            LPWSTR raw = nullptr;
                            if (SUCCEEDED(args->get_Uri(&raw)) && raw) {
                                std::wstring target(raw);
                                CoTaskMemFree(raw);
                                if (!IsHttpsUri(target)) {
                                    args->put_Cancel(TRUE);
                                    BOOL userInitiated = FALSE;
                                    args->get_IsUserInitiated(&userInitiated);
                                    if (userInitiated) OpenExternally(target);
                                }
                            }
                            return S_OK;
                        }).Get(), &token);
                g_webPanel->add_NewWindowRequested(
                    Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                        [](ICoreWebView2* view, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                            BOOL userInitiated = FALSE;
                            args->get_IsUserInitiated(&userInitiated);
                            LPWSTR raw = nullptr;
                            if (SUCCEEDED(args->get_Uri(&raw)) && raw) {
                                std::wstring target(raw);
                                CoTaskMemFree(raw);
                                args->put_Handled(TRUE);
                                if (userInitiated && IsHttpsUri(target)) view->Navigate(target.c_str());
                                else if (userInitiated) OpenExternally(target);
                            } else {
                                args->put_Handled(TRUE);
                            }
                            return S_OK;
                        }).Get(), &token);
                g_webPanel->add_PermissionRequested(
                    Callback<ICoreWebView2PermissionRequestedEventHandler>(
                        [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
                            return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
                        }).Get(), &token);
                g_webPanel->add_NavigationCompleted(
                    Callback<ICoreWebView2NavigationCompletedEventHandler>(
                        [](ICoreWebView2* view, ICoreWebView2NavigationCompletedEventArgs*) -> HRESULT {
                            LPWSTR raw = nullptr;
                            std::wstring currentUrl;
                            if (SUCCEEDED(view->get_Source(&raw)) && raw) { currentUrl = raw; CoTaskMemFree(raw); }
                            LPWSTR title = nullptr;
                            std::wstring currentTitle;
                            if (SUCCEEDED(view->get_DocumentTitle(&title)) && title) { currentTitle = title; CoTaskMemFree(title); }
                            EmitToMain("{\"event\":\"webpanel:navigated\",\"url\":" + JsonEscapeWide(currentUrl) + ",\"title\":" + JsonEscapeWide(currentTitle) + "}");
                            return S_OK;
                        }).Get(), &token);

                if (!g_webPanelPendingUrl.empty()) g_webPanel->Navigate(g_webPanelPendingUrl.c_str());
                ResizeWebPanel(g_mainHwnd);
                ReplyOk(callerPtr.Get(), rid);
                return S_OK;
            }).Get());
    if (FAILED(hr)) {
        g_webPanelLoading = false;
        CloseWebPanel();
        ReplyError(caller, reqId, "Impossible de démarrer WebView2 pour le panneau web.");
    }
}

// =====================================================================
//  Window Geometry, Styling & Click-Through Helpers
// =====================================================================
static void ValidateMonitorRect(int& x, int& y, int& w, int& h, bool hasPos) {
    w = std::max(160, w);
    h = std::max(120, h);
    RECT desired;
    if (hasPos) {
        desired = { x, y, x + w, y + h };
    } else if (g_mainHwnd && IsWindow(g_mainHwnd)) {
        RECT mainRc;
        GetWindowRect(g_mainHwnd, &mainRc);
        int cx = (mainRc.left + mainRc.right) / 2;
        int cy = (mainRc.top + mainRc.bottom) / 2;
        desired = { cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2 };
    } else {
        desired = { 120, 120, 120 + w, 120 + h };
    }

    HMONITOR mon = MonitorFromRect(&desired, MONITOR_DEFAULTTONEAREST);
    MONITORINFO mi = { sizeof(mi) };
    if (GetMonitorInfoW(mon, &mi)) {
        RECT work = mi.rcWork;
        int workW = std::max(160L, work.right - work.left);
        int workH = std::max(120L, work.bottom - work.top);
        w = std::min(w, workW);
        h = std::min(h, workH);
        if (!hasPos) {
            x = work.left + (workW - w) / 2;
            y = work.top + (workH - h) / 2;
        } else {
            x = std::clamp(desired.left, work.left, std::max(work.left, work.right - std::min(w, 80)));
            y = std::clamp(desired.top, work.top, std::max(work.top, work.bottom - std::min(h, 60)));
        }
    } else if (!hasPos) {
        x = desired.left;
        y = desired.top;
    }
}

static int FramelessResizeInset(HWND hwnd, const OpaleWindow* win) {
    if (!win || !win->frameless || !hwnd || IsZoomed(hwnd)) return 0;
    const int dipInset = win->kind == L"pureref" ? PUREREF_EDGE : 5;
    return std::max(4, MulDiv(dipInset, GetDpiForWindow(hwnd), 96));
}

static int FramelessTopInset(HWND hwnd, const OpaleWindow* win) {
    const int inset = FramelessResizeInset(hwnd, win);
    if (inset <= 0 || win->kind != L"pureref") return inset;
    return std::max(inset, MulDiv(PUREREF_TOP_BAND, GetDpiForWindow(hwnd), 96));
}

static RECT WebViewBoundsForWindow(HWND hwnd, const OpaleWindow* win) {
    RECT rc{};
    GetClientRect(hwnd, &rc);
    const int inset = FramelessResizeInset(hwnd, win);
    const int top = FramelessTopInset(hwnd, win);
    if (inset > 0 && (rc.right - rc.left) > inset * 4 && (rc.bottom - rc.top) > (top + inset) * 2) {
        rc.left += inset;
        rc.right -= inset;
        rc.bottom -= inset;
        rc.top += top;
    }
    return rc;
}

static bool IsPointInUnlockRegion(const OpaleWindow* win, POINT screenPoint) {
    if (!win || !win->hwnd || !IsWindow(win->hwnd) || !win->unlockRegionValid) return false;
    RECT content = WebViewBoundsForWindow(win->hwnd, win);
    POINT topLeft{ content.left, content.top };
    POINT bottomRight{ content.right, content.bottom };
    if (!ClientToScreen(win->hwnd, &topLeft) || !ClientToScreen(win->hwnd, &bottomRight)) return false;
    const double width = static_cast<double>(bottomRight.x - topLeft.x);
    const double height = static_cast<double>(bottomRight.y - topLeft.y);
    if (width <= 0.0 || height <= 0.0) return false;
    RECT target{
        topLeft.x + static_cast<LONG>(std::floor(win->unlockX * width)),
        topLeft.y + static_cast<LONG>(std::floor(win->unlockY * height)),
        topLeft.x + static_cast<LONG>(std::ceil((win->unlockX + win->unlockW) * width)),
        topLeft.y + static_cast<LONG>(std::ceil((win->unlockY + win->unlockH) * height)),
    };
    return PtInRect(&target, screenPoint) != FALSE;
}

static bool IsPointInReferenceDragFrame(const OpaleWindow* win, POINT screenPoint) {
    if (!win || !win->frameless || win->kind != L"pureref" || !win->hwnd || !IsWindow(win->hwnd)) return false;
    RECT client{};
    GetClientRect(win->hwnd, &client);
    POINT topLeft{ client.left, client.top };
    POINT bottomRight{ client.right, client.bottom };
    if (!ClientToScreen(win->hwnd, &topLeft) || !ClientToScreen(win->hwnd, &bottomRight)) return false;
    if (screenPoint.x < topLeft.x || screenPoint.x >= bottomRight.x || screenPoint.y < topLeft.y || screenPoint.y >= bottomRight.y) return false;
    const int edge = FramelessResizeInset(win->hwnd, win);
    const int top = FramelessTopInset(win->hwnd, win);
    const int x = screenPoint.x - topLeft.x;
    const int y = screenPoint.y - topLeft.y;
    return x < edge || y < top || x >= (bottomRight.x - topLeft.x) - edge || y >= (bottomRight.y - topLeft.y) - edge;
}

static void SetClickThroughPointerState(OpaleWindow* win, bool interactive) {
    if (!win || !win->hwnd || !IsWindow(win->hwnd)) return;
    win->clickThroughInteractive = interactive;
    LONG_PTR ex = GetWindowLongPtrW(win->hwnd, GWL_EXSTYLE);
    const bool passThrough = win->clickThrough && !win->clickThroughInteractive;
    const bool hasPassThrough = (ex & WS_EX_TRANSPARENT) != 0;
    if (passThrough == hasPassThrough) return;
    if (passThrough) ex |= WS_EX_TRANSPARENT;
    else ex &= ~WS_EX_TRANSPARENT;
    SetWindowLongPtrW(win->hwnd, GWL_EXSTYLE, ex);
    SetWindowPos(win->hwnd, nullptr, 0, 0, 0, 0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

static LRESULT CALLBACK ClickThroughMouseProc(int code, WPARAM message, LPARAM data) {
    if (code == HC_ACTION && data) {
        const auto* mouse = reinterpret_cast<const MSLLHOOKSTRUCT*>(data);
        const bool buttonUp = message == WM_LBUTTONUP || message == WM_RBUTTONUP || message == WM_MBUTTONUP ||
            message == WM_XBUTTONUP;
        const bool buttonDown = !buttonUp && (
            (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0 ||
            (GetAsyncKeyState(VK_RBUTTON) & 0x8000) != 0 ||
            (GetAsyncKeyState(VK_MBUTTON) & 0x8000) != 0);
        for (auto& item : g_windows) {
            OpaleWindow* win = item.second.get();
            if (!win->clickThrough || !win->hwnd || !IsWindow(win->hwnd)) continue;
            const bool overTarget = IsPointInUnlockRegion(win, mouse->pt) || IsPointInReferenceDragFrame(win, mouse->pt);
            const bool keepForDrag = win->clickThroughInteractive && buttonDown;
            SetClickThroughPointerState(win, overTarget || keepForDrag);
        }
    }
    return CallNextHookEx(g_clickThroughMouseHook, code, message, data);
}

static bool InstallClickThroughMouseHook() {
    if (g_clickThroughMouseHook) return true;
    g_clickThroughMouseHook = SetWindowsHookExW(WH_MOUSE_LL, ClickThroughMouseProc, GetModuleHandleW(nullptr), 0);
    return g_clickThroughMouseHook != nullptr;
}

static void ApplyWindowAttributes(OpaleWindow* win) {
    if (!win || !win->hwnd || !IsWindow(win->hwnd)) return;
    HWND hwnd = win->hwnd;

    if (!win->isMain) {
        LONG_PTR style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        if (win->frameless) {
            style &= ~(WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_BORDER);
            style |= (WS_POPUP | WS_THICKFRAME | WS_CLIPCHILDREN | WS_CLIPSIBLINGS);
        } else {
            style &= ~WS_POPUP;
            style |= (WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN);
        }
        SetWindowLongPtrW(hwnd, GWL_STYLE, style);

        LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        ex |= WS_EX_LAYERED;
        if (win->skipTaskbar) ex |= WS_EX_TOOLWINDOW;
        else ex &= ~WS_EX_TOOLWINDOW;
        if (win->clickThrough && !win->clickThroughInteractive) ex |= WS_EX_TRANSPARENT;
        else ex &= ~WS_EX_TRANSPARENT;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);

        double op = std::clamp(win->opacity, 0.05, 1.0);
        BYTE alpha = static_cast<BYTE>(std::lround(op * 255.0));
        SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);

        if (win->kind == L"pureref") {
            const COLORREF border = win->frameColor;
            DwmSetWindowAttribute(hwnd, 34 /* DWMWA_BORDER_COLOR */, &border, sizeof(border));
        }

        MARGINS margins = win->transparentBg ? MARGINS{ -1, -1, -1, -1 } : MARGINS{ 0, 0, 0, 0 };
        DwmExtendFrameIntoClientArea(hwnd, &margins);

        if (win->controller) {
            ComPtr<ICoreWebView2Controller2> c2;
            if (SUCCEEDED(win->controller.As(&c2))) {
                COREWEBVIEW2_COLOR bg = win->transparentBg
                    ? COREWEBVIEW2_COLOR{ 0, 0, 0, 0 }
                    : COREWEBVIEW2_COLOR{ 255, 0x1e, 0x1d, 0x25 };
                c2->put_DefaultBackgroundColor(bg);
            }
            win->controller->put_Bounds(WebViewBoundsForWindow(hwnd, win));
        }
        if (win->frameless) InvalidateRect(hwnd, nullptr, TRUE);
    } else {
        LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if (win->clickThrough && !win->clickThroughInteractive) ex |= (WS_EX_LAYERED | WS_EX_TRANSPARENT);
        else ex &= ~WS_EX_TRANSPARENT;
        if (win->opacity < 0.999) {
            ex |= WS_EX_LAYERED;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
            BYTE alpha = static_cast<BYTE>(std::lround(std::clamp(win->opacity, 0.2, 1.0) * 255.0));
            SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
        } else {
            if (ex & WS_EX_LAYERED) {
                SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
                if (!win->clickThrough) ex &= ~WS_EX_LAYERED;
            }
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
        }
    }

    SetWindowPos(hwnd, win->topmost ? HWND_TOPMOST : HWND_NOTOPMOST,
        0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

static void UnlockAllClickThrough() {
    bool changed = false;
    for (auto& kv : g_windows) {
        OpaleWindow* win = kv.second.get();
        if (!win->hwnd || !IsWindow(win->hwnd)) continue;
        LONG_PTR ex = GetWindowLongPtrW(win->hwnd, GWL_EXSTYLE);
        if (win->clickThrough || (ex & WS_EX_TRANSPARENT)) {
            win->clickThrough = false;
            win->clickThroughInteractive = false;
            ex &= ~WS_EX_TRANSPARENT;
            SetWindowLongPtrW(win->hwnd, GWL_EXSTYLE, ex);
            SetWindowPos(win->hwnd, nullptr, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
            changed = true;
        }
    }
    (void)changed;
    EmitToAll("{\"event\":\"window:unlocked-all\"}");
}

// =====================================================================
//  Screen Color Picker Overlay (Virtual Desktop Capture + 11x11 Loupe)
// =====================================================================
struct ColorPickerState {
    HWND hwnd = nullptr;
    int vx = 0, vy = 0, vw = 0, vh = 0;
    HDC memDc = nullptr;
    HBITMAP dib = nullptr;
    HBITMAP oldBmp = nullptr;
    uint8_t* pixels = nullptr; // BGRA top-down
    int stride = 0;
    POINT cursor = { 0, 0 };
    ComPtr<ICoreWebView2> requester;
    std::string reqId;
    bool active = false;
    RECT cancel{};          // « Annuler » button, in overlay coordinates
    bool hasCancel = false;
};
static ColorPickerState g_picker;

static bool IsOverPickerCancel() {
    if (!g_picker.hasCancel) return false;
    POINT pt;
    GetCursorPos(&pt);
    POINT local{ pt.x - g_picker.vx, pt.y - g_picker.vy };
    return PtInRect(&g_picker.cancel, local) != FALSE;
}

static void CleanupColorPicker() {
    g_picker.active = false;
    g_picker.requester.Reset();
    g_picker.reqId.clear();
    if (g_picker.hwnd && IsWindow(g_picker.hwnd)) {
        HWND h = g_picker.hwnd;
        g_picker.hwnd = nullptr;
        DestroyWindow(h);
    }
    if (g_picker.memDc) {
        if (g_picker.oldBmp) SelectObject(g_picker.memDc, g_picker.oldBmp);
        DeleteDC(g_picker.memDc);
        g_picker.memDc = nullptr;
    }
    if (g_picker.dib) { DeleteObject(g_picker.dib); g_picker.dib = nullptr; }
    g_picker.oldBmp = nullptr;
    g_picker.pixels = nullptr;
}

static bool SamplePickerPixel(int screenX, int screenY, uint8_t& r, uint8_t& g, uint8_t& b) {
    if (!g_picker.pixels) return false;
    int lx = std::clamp(screenX - g_picker.vx, 0, g_picker.vw - 1);
    int ly = std::clamp(screenY - g_picker.vy, 0, g_picker.vh - 1);
    const uint8_t* p = g_picker.pixels + ly * g_picker.stride + lx * 4;
    b = p[0];
    g = p[1];
    r = p[2];
    return true;
}

static LRESULT CALLBACK ColorPickerProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
    case WM_SETCURSOR:
        SetCursor(LoadCursor(nullptr, IsOverPickerCancel() ? IDC_HAND : IDC_CROSS));
        return TRUE;
    case WM_MOUSEMOVE: {
        GetCursorPos(&g_picker.cursor);
        InvalidateRect(hwnd, nullptr, FALSE);
        return 0;
    }
    case WM_LBUTTONDOWN: {
        if (IsOverPickerCancel()) {
            SendMessageW(hwnd, WM_RBUTTONDOWN, 0, 0);
            return 0;
        }
        POINT pt;
        GetCursorPos(&pt);
        uint8_t r = 0, g = 0, b = 0;
        SamplePickerPixel(pt.x, pt.y, r, g, b);
        char hex[16];
        std::snprintf(hex, sizeof(hex), "#%02X%02X%02X", (unsigned)r, (unsigned)g, (unsigned)b);
        ComPtr<ICoreWebView2> reqView = g_picker.requester;
        std::string rid = g_picker.reqId;
        CleanupColorPicker();
        if (reqView) {
            std::string extra = "\"hex\":" + JsonEscapeUtf8(hex) +
                ",\"r\":" + std::to_string((int)r) +
                ",\"g\":" + std::to_string((int)g) +
                ",\"b\":" + std::to_string((int)b);
            ReplyOk(reqView.Get(), rid, extra);
        }
        return 0;
    }
    case WM_RBUTTONDOWN: {
        ComPtr<ICoreWebView2> reqView = g_picker.requester;
        std::string rid = g_picker.reqId;
        CleanupColorPicker();
        if (reqView) PostJsonToWebView(reqView.Get(), "{\"reqId\":" + rid + ",\"ok\":false,\"cancelled\":true}");
        return 0;
    }
    case WM_KEYDOWN:
        if (w == VK_ESCAPE) {
            ComPtr<ICoreWebView2> reqView = g_picker.requester;
            std::string rid = g_picker.reqId;
            CleanupColorPicker();
            if (reqView) PostJsonToWebView(reqView.Get(), "{\"reqId\":" + rid + ",\"ok\":false,\"cancelled\":true}");
            return 0;
        }
        break;
    case WM_KILLFOCUS:
        if (g_picker.active) {
            ComPtr<ICoreWebView2> reqView = g_picker.requester;
            std::string rid = g_picker.reqId;
            CleanupColorPicker();
            if (reqView) PostJsonToWebView(reqView.Get(), "{\"reqId\":" + rid + ",\"ok\":false,\"cancelled\":true}");
            return 0;
        }
        break;
    case WM_CLOSE: {
        ComPtr<ICoreWebView2> reqView = g_picker.requester;
        std::string rid = g_picker.reqId;
        CleanupColorPicker();
        if (reqView && !rid.empty()) {
            PostJsonToWebView(reqView.Get(), "{\"reqId\":" + rid + ",\"ok\":false,\"cancelled\":true}");
        }
        return 0;
    }
    case WM_DESTROY:
        if (g_picker.active) {
            ComPtr<ICoreWebView2> reqView = g_picker.requester;
            std::string rid = g_picker.reqId;
            g_picker.hwnd = nullptr;
            CleanupColorPicker();
            if (reqView && !rid.empty()) {
                PostJsonToWebView(reqView.Get(), "{\"reqId\":" + rid + ",\"ok\":false,\"cancelled\":true}");
            }
        }
        return 0;
    case WM_ERASEBKGND:
        return 1;
    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdc = BeginPaint(hwnd, &ps);
        RECT rc;
        GetClientRect(hwnd, &rc);
        int cw = rc.right - rc.left;
        int ch = rc.bottom - rc.top;

        HDC backDc = CreateCompatibleDC(hdc);
        HBITMAP backBmp = CreateCompatibleBitmap(hdc, cw, ch);
        HBITMAP oldBack = (HBITMAP)SelectObject(backDc, backBmp);

        if (g_picker.memDc) {
            BitBlt(backDc, 0, 0, cw, ch, g_picker.memDc, 0, 0, SRCCOPY);
        }

        int mx = g_picker.cursor.x - g_picker.vx;
        int my = g_picker.cursor.y - g_picker.vy;
        const int dpi = GetDpiForWindow(hwnd);
        const int cell = std::max(8, MulDiv(12, dpi, 96));
        const int gridN = 11;
        const int loupeSize = gridN * cell;
        const int labelH = MulDiv(28, dpi, 96);
        const int offset = MulDiv(22, dpi, 96);

        int lx = mx + offset;
        int ly = my + offset;
        if (lx + loupeSize + 8 > cw) lx = mx - offset - loupeSize;
        if (ly + loupeSize + labelH + 8 > ch) ly = my - offset - loupeSize - labelH;
        lx = std::max(4, lx);
        ly = std::max(4, ly);

        // The « Annuler » button is drawn by the overlay itself, over the one
        // that started the capture: it is the only spot where a click quits.
        const bool overCancel = IsOverPickerCancel();
        if (g_picker.hasCancel) {
            HBRUSH red = CreateSolidBrush(overCancel ? RGB(0xb9, 0x1c, 0x1c) : RGB(0xdc, 0x26, 0x26));
            HPEN redPen = CreatePen(PS_SOLID, 1, RGB(0xfc, 0xa5, 0xa5));
            HGDIOBJ prevBrush = SelectObject(backDc, red);
            HGDIOBJ prevPen = SelectObject(backDc, redPen);
            const int radius = MulDiv(12, dpi, 96);
            RoundRect(backDc, g_picker.cancel.left, g_picker.cancel.top, g_picker.cancel.right, g_picker.cancel.bottom, radius, radius);
            HFONT buttonFont = CreateFontW(-MulDiv(13, dpi, 96), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
            HGDIOBJ prevFont = SelectObject(backDc, buttonFont);
            SetBkMode(backDc, TRANSPARENT);
            SetTextColor(backDc, RGB(255, 255, 255));
            RECT caption = g_picker.cancel;
            DrawTextW(backDc, L"\u2715  Annuler", -1, &caption, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            SelectObject(backDc, prevFont);
            SelectObject(backDc, prevPen);
            SelectObject(backDc, prevBrush);
            DeleteObject(buttonFont);
            DeleteObject(redPen);
            DeleteObject(red);
        }
        if (overCancel) {
            BitBlt(hdc, 0, 0, cw, ch, backDc, 0, 0, SRCCOPY);
            SelectObject(backDc, oldBack);
            DeleteObject(backBmp);
            DeleteDC(backDc);
            EndPaint(hwnd, &ps);
            return 0;
        }

        // Background shadow/frame for loupe
        RECT box = { lx - 2, ly - 2, lx + loupeSize + 2, ly + loupeSize + labelH + 2 };
        HBRUSH bgBrush = CreateSolidBrush(RGB(22, 21, 28));
        FillRect(backDc, &box, bgBrush);
        DeleteObject(bgBrush);

        if (g_picker.memDc) {
            SetStretchBltMode(backDc, COLORONCOLOR);
            StretchBlt(backDc, lx, ly, loupeSize, loupeSize,
                g_picker.memDc, mx - 5, my - 5, gridN, gridN, SRCCOPY);
        }

        // Grid center reticle (middle 1x1 cell)
        int cx0 = lx + 5 * cell;
        int cy0 = ly + 5 * cell;
        HPEN whitePen = CreatePen(PS_SOLID, 2, RGB(255, 255, 255));
        HPEN blackPen = CreatePen(PS_SOLID, 1, RGB(20, 20, 25));
        HBRUSH nullBrush = (HBRUSH)GetStockObject(NULL_BRUSH);
        HGDIOBJ oldBrush = SelectObject(backDc, nullBrush);
        HGDIOBJ oldPen = SelectObject(backDc, whitePen);
        Rectangle(backDc, cx0, cy0, cx0 + cell, cy0 + cell);
        SelectObject(backDc, blackPen);
        Rectangle(backDc, cx0 - 1, cy0 - 1, cx0 + cell + 1, cy0 + cell + 1);
        Rectangle(backDc, lx - 1, ly - 1, lx + loupeSize + 1, ly + loupeSize + 1);

        // Label with color swatch + HEX
        uint8_t r = 0, g = 0, b = 0;
        SamplePickerPixel(g_picker.cursor.x, g_picker.cursor.y, r, g, b);
        RECT swatchRc = { lx + 6, ly + loupeSize + 5, lx + 6 + (labelH - 10), ly + loupeSize + labelH - 5 };
        HBRUSH swBrush = CreateSolidBrush(RGB(r, g, b));
        FillRect(backDc, &swatchRc, swBrush);
        DeleteObject(swBrush);
        Rectangle(backDc, swatchRc.left - 1, swatchRc.top - 1, swatchRc.right + 1, swatchRc.bottom + 1);

        wchar_t label[48];
        std::swprintf(label, 48, L"#%02X%02X%02X  (%u,%u,%u)", (unsigned)r, (unsigned)g, (unsigned)b, (unsigned)r, (unsigned)g, (unsigned)b);
        SetBkMode(backDc, TRANSPARENT);
        SetTextColor(backDc, RGB(240, 239, 245));
        HFONT font = CreateFontW(-MulDiv(12, dpi, 96), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
            DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, FIXED_PITCH | FF_MODERN, L"Consolas");
        HGDIOBJ oldFont = SelectObject(backDc, font);
        RECT textRc = { swatchRc.right + 8, ly + loupeSize, lx + loupeSize - 4, ly + loupeSize + labelH };
        DrawTextW(backDc, label, -1, &textRc, DT_LEFT | DT_VCENTER | DT_SINGLELINE);
        SelectObject(backDc, oldFont);
        DeleteObject(font);

        SelectObject(backDc, oldPen);
        SelectObject(backDc, oldBrush);
        DeleteObject(whitePen);
        DeleteObject(blackPen);

        BitBlt(hdc, 0, 0, cw, ch, backDc, 0, 0, SRCCOPY);
        SelectObject(backDc, oldBack);
        DeleteObject(backBmp);
        DeleteDC(backDc);
        EndPaint(hwnd, &ps);
        return 0;
    }
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

static void StartScreenColorPicker(ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    if (g_picker.active) {
        ComPtr<ICoreWebView2> prevView = g_picker.requester;
        std::string prevId = g_picker.reqId;
        CleanupColorPicker();
        if (prevView) PostJsonToWebView(prevView.Get(), "{\"reqId\":" + prevId + ",\"ok\":false,\"cancelled\":true}");
    }

    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    int vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vw <= 0 || vh <= 0) {
        ReplyError(caller, reqId, "Impossible de lire les dimensions de l'écran.");
        return;
    }

    HDC screenDc = GetDC(nullptr);
    HDC memDc = CreateCompatibleDC(screenDc);
    BITMAPINFO bmi = {};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = vw;
    bmi.bmiHeader.biHeight = -vh; // top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    uint8_t* bits = nullptr;
    HBITMAP dib = CreateDIBSection(memDc, &bmi, DIB_RGB_COLORS, reinterpret_cast<void**>(&bits), nullptr, 0);
    if (!dib || !bits) {
        if (dib) DeleteObject(dib);
        DeleteDC(memDc);
        ReleaseDC(nullptr, screenDc);
        ReplyError(caller, reqId, "Capture écran impossible.");
        return;
    }
    HBITMAP oldBmp = (HBITMAP)SelectObject(memDc, dib);
    BitBlt(memDc, 0, 0, vw, vh, screenDc, vx, vy, SRCCOPY | CAPTUREBLT);
    ReleaseDC(nullptr, screenDc);

    WNDCLASSW wc = {};
    wc.lpfnWndProc = ColorPickerProc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.hCursor = LoadCursor(nullptr, IDC_CROSS);
    wc.lpszClassName = PICKER_CLASS;
    RegisterClassW(&wc);

    HWND overlay = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
        PICKER_CLASS, L"Pipette Opale", WS_POPUP,
        vx, vy, vw, vh, nullptr, nullptr, wc.hInstance, nullptr);
    if (!overlay) {
        SelectObject(memDc, oldBmp);
        DeleteObject(dib);
        DeleteDC(memDc);
        ReplyError(caller, reqId, "Impossible de créer la fenêtre de pipette.");
        return;
    }

    g_picker.hwnd = overlay;
    g_picker.vx = vx;
    g_picker.vy = vy;
    g_picker.vw = vw;
    g_picker.vh = vh;
    g_picker.memDc = memDc;
    g_picker.dib = dib;
    g_picker.oldBmp = oldBmp;
    g_picker.pixels = bits;
    g_picker.stride = vw * 4;
    g_picker.requester = caller;
    g_picker.reqId = reqId;
    g_picker.active = true;
    g_picker.hasCancel = false;
    const JsonValue* rect = ReqParam(req, "cancelRect");
    OpaleWindow* source = FindWindowByWebView(caller);
    if (rect && rect->type == JsonValue::Object && source && source->controller && source->hwnd) {
        auto fraction = [&](const char* key) {
            const JsonValue* v = rect->get(key);
            return std::clamp(v ? v->asDouble() : 0.0, 0.0, 1.0);
        };
        RECT view{};
        POINT origin{};
        if (SUCCEEDED(source->controller->get_Bounds(&view))) {
            origin = { view.left, view.top };
            ClientToScreen(source->hwnd, &origin);
            const double width = view.right - view.left, height = view.bottom - view.top;
            g_picker.cancel.left = origin.x - vx + static_cast<LONG>(std::floor(fraction("x") * width));
            g_picker.cancel.top = origin.y - vy + static_cast<LONG>(std::floor(fraction("y") * height));
            g_picker.cancel.right = g_picker.cancel.left + static_cast<LONG>(std::ceil(fraction("width") * width));
            g_picker.cancel.bottom = g_picker.cancel.top + static_cast<LONG>(std::ceil(fraction("height") * height));
            g_picker.hasCancel = !IsRectEmpty(&g_picker.cancel);
        }
    }
    GetCursorPos(&g_picker.cursor);

    ShowWindow(overlay, SW_SHOW);
    SetForegroundWindow(overlay);
    SetFocus(overlay);
}

// =====================================================================
//  Clipboard Monitor
// =====================================================================
static void HandleClipboardUpdate() {
    if (!g_clipboardMonitor) return;
    DWORD seq = GetClipboardSequenceNumber();
    if (seq && seq == g_lastClipboardSeq) return;
    g_lastClipboardSeq = seq;

    static const UINT cfExclude = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
    static const UINT cfCanHistory = RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");

    if (cfExclude && IsClipboardFormatAvailable(cfExclude)) return;
    if (!OpenClipboard(g_mainHwnd)) return;

    bool allow = true;
    if (cfCanHistory && IsClipboardFormatAvailable(cfCanHistory)) {
        HANDLE h = GetClipboardData(cfCanHistory);
        if (h) {
            const DWORD* val = static_cast<const DWORD*>(GlobalLock(h));
            if (val && GlobalSize(h) >= sizeof(DWORD) && *val == 0) allow = false;
            if (val) GlobalUnlock(h);
        }
    }

    if (allow) {
        if (IsClipboardFormatAvailable(CF_UNICODETEXT)) {
            HANDLE h = GetClipboardData(CF_UNICODETEXT);
            if (h) {
                const wchar_t* text = static_cast<const wchar_t*>(GlobalLock(h));
                if (text) {
                    std::wstring ws(text);
                    GlobalUnlock(h);
                    if (ws.size() > 262144) ws.resize(262144);
                    if (!ws.empty()) {
                        EmitToMain("{\"event\":\"clipboard:update\",\"kind\":\"text\",\"text\":" + JsonEscapeWide(ws) + "}");
                    }
                }
            }
        } else if (IsClipboardFormatAvailable(CF_DIB) || IsClipboardFormatAvailable(CF_BITMAP)) {
            EmitToMain("{\"event\":\"clipboard:update\",\"kind\":\"image-available\"}");
        }
    }
    CloseClipboard();
}

// =====================================================================
//  Native File / Folder Pickers & Safe Shell Open
// =====================================================================
static void HandlePickFile(HWND owner, ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    ComPtr<ICoreWebView2> callerRef(caller);
    ComPtr<IFileOpenDialog> dlg;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dlg)))) {
        ReplyError(callerRef.Get(), reqId, "Sélecteur de fichiers indisponible.");
        return;
    }
    const JsonValue* titleV = ReqParam(req, "title");
    std::wstring title = titleV ? titleV->asWide(L"Choisir un fichier") : L"Choisir un fichier";
    dlg->SetTitle(title.c_str());

    DWORD flags = 0;
    dlg->GetOptions(&flags);
    flags |= FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST;
    const JsonValue* multiV = ReqParam(req, "multiple");
    if (multiV && multiV->asBool(false)) flags |= FOS_ALLOWMULTISELECT;
    dlg->SetOptions(flags);

    std::vector<std::wstring> filterNames;
    std::vector<std::wstring> filterSpecs;
    std::vector<COMDLG_FILTERSPEC> specs;
    const JsonValue* filtersV = ReqParam(req, "filters");
    if (filtersV && filtersV->type == JsonValue::Array) {
        for (const auto& item : filtersV->arrVal) {
            if (item.type != JsonValue::Object) continue;
            std::wstring name = item.get("name") ? item.get("name")->asWide(L"Fichiers") : L"Fichiers";
            std::wstring pat;
            if (const JsonValue* p = item.get("pattern")) pat = p->asWide();
            else if (const JsonValue* exts = item.get("extensions")) {
                if (exts->type == JsonValue::Array) {
                    for (size_t k = 0; k < exts->arrVal.size(); ++k) {
                        if (k) pat += L";";
                        pat += L"*." + exts->arrVal[k].asWide();
                    }
                }
            }
            if (!pat.empty()) {
                filterNames.push_back(name);
                filterSpecs.push_back(pat);
            }
        }
        for (size_t k = 0; k < filterNames.size(); ++k) {
            specs.push_back({ filterNames[k].c_str(), filterSpecs[k].c_str() });
        }
        if (!specs.empty()) dlg->SetFileTypes(static_cast<UINT>(specs.size()), specs.data());
    }

    HRESULT hr = dlg->Show(owner);
    if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED) || FAILED(hr)) {
        ReplyOk(callerRef.Get(), reqId, "\"cancelled\":true,\"paths\":[]");
        return;
    }

    std::vector<std::wstring> paths;
    ComPtr<IShellItemArray> items;
    if (SUCCEEDED(dlg->GetResults(&items)) && items) {
        DWORD count = 0;
        items->GetCount(&count);
        for (DWORD i = 0; i < count; ++i) {
            ComPtr<IShellItem> item;
            LPWSTR p = nullptr;
            if (SUCCEEDED(items->GetItemAt(i, &item)) && SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) {
                paths.emplace_back(p);
                CoTaskMemFree(p);
            }
        }
    }
    if (paths.empty()) {
        ReplyOk(callerRef.Get(), reqId, "\"cancelled\":true,\"paths\":[]");
        return;
    }
    std::string arr = "[";
    for (size_t i = 0; i < paths.size(); ++i) {
        if (i) arr.push_back(',');
        arr += JsonEscapeWide(paths[i]);
    }
    arr.push_back(']');
    ReplyOk(callerRef.Get(), reqId, "\"cancelled\":false,\"path\":" + JsonEscapeWide(paths[0]) + ",\"paths\":" + arr);
}

static void HandlePickFolder(HWND owner, ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    ComPtr<ICoreWebView2> callerRef(caller);
    ComPtr<IFileOpenDialog> dlg;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dlg)))) {
        ReplyError(callerRef.Get(), reqId, "Sélecteur de dossier indisponible.");
        return;
    }
    const JsonValue* titleV = ReqParam(req, "title");
    std::wstring title = titleV ? titleV->asWide(L"Choisir un dossier") : L"Choisir un dossier";
    dlg->SetTitle(title.c_str());

    DWORD flags = 0;
    dlg->GetOptions(&flags);
    dlg->SetOptions(flags | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);

    HRESULT hr = dlg->Show(owner);
    if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED) || FAILED(hr)) {
        ReplyOk(callerRef.Get(), reqId, "\"cancelled\":true");
        return;
    }
    ComPtr<IShellItem> item;
    LPWSTR p = nullptr;
    if (SUCCEEDED(dlg->GetResult(&item)) && SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) {
        std::wstring path(p);
        CoTaskMemFree(p);
        ReplyOk(callerRef.Get(), reqId, "\"cancelled\":false,\"path\":" + JsonEscapeWide(path));
    } else {
        ReplyOk(callerRef.Get(), reqId, "\"cancelled\":true");
    }
}

static bool IsBlockedShellExtension(const std::wstring& path) {
    size_t slash = path.find_last_of(L"\\/");
    size_t dot = path.find_last_of(L'.');
    if (dot == std::wstring::npos || (slash != std::wstring::npos && dot < slash)) return false;
    std::wstring ext = path.substr(dot);
    for (wchar_t& ch : ext) ch = static_cast<wchar_t>(std::towlower(ch));
    static const wchar_t* const blocked[] = {
        L".exe", L".bat", L".cmd", L".ps1", L".vbs", L".vbe", L".js", L".jse",
        L".wsf", L".wsh", L".msi", L".msp", L".scr", L".com", L".pif", L".lnk",
        L".hta", L".cpl", L".reg", L".dll"
    };
    for (const wchar_t* b : blocked) {
        if (ext == b) return true;
    }
    return false;
}

static void HandleShellOpen(ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    const JsonValue* tv = ReqParam(req, "target");
    if (!tv) tv = ReqParam(req, "path");
    if (!tv) tv = ReqParam(req, "url");
    std::wstring target = tv ? tv->asWide() : L"";
    if (target.empty()) {
        ReplyError(caller, reqId, "Cible manquante.");
        return;
    }
    bool isUrl = StartsWithI(target, L"http://") || StartsWithI(target, L"https://");
    std::wstring launchTarget = target;
    if (!isUrl) {
        if (StartsWithI(target, L"\\\\") || StartsWithI(target, L"//") ||
            !(target.size() >= 3 && std::iswalpha(target[0]) && target[1] == L':' && (target[2] == L'\\' || target[2] == L'/'))) {
            ReplyError(caller, reqId, "Chemin absolu local requis (UNC et chemins relatifs interdits).");
            return;
        }
        DWORD needed = GetFullPathNameW(target.c_str(), 0, nullptr, nullptr);
        if (needed == 0) {
            ReplyError(caller, reqId, "Chemin invalide.");
            return;
        }
        std::wstring canon(needed, L'\0');
        DWORD written = GetFullPathNameW(target.c_str(), needed, canon.data(), nullptr);
        if (written == 0 || written >= needed) {
            ReplyError(caller, reqId, "Chemin invalide.");
            return;
        }
        canon.resize(written);
        if (StartsWithI(canon, L"\\\\") || StartsWithI(canon, L"//")) {
            ReplyError(caller, reqId, "Chemin réseau UNC interdit.");
            return;
        }
        DWORD attrs = GetFileAttributesW(canon.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) {
            ReplyError(caller, reqId, "Cible introuvable ou protocole non autorisé.");
            return;
        }
        if ((attrs & FILE_ATTRIBUTE_DIRECTORY) == 0 && IsBlockedShellExtension(canon)) {
            ReplyError(caller, reqId, "Extension exécutable non autorisée via shell:open.");
            return;
        }
        launchTarget = canon;
    }
    HINSTANCE res = ShellExecuteW(nullptr, L"open", launchTarget.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    if (reinterpret_cast<INT_PTR>(res) <= 32) {
        ReplyError(caller, reqId, "Impossible d'ouvrir la cible.");
        return;
    }
    ReplyOk(caller, reqId);
}

// =====================================================================
//  Forward Declarations & WebView2 Setup for Main + Secondary Windows
// =====================================================================
static void HandleJsonMessage(HWND hwnd, ICoreWebView2* sender, const std::string& utf8Msg);
static LRESULT CALLBACK SubWndProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l);

static void AttachCommonWebViewHandlers(OpaleWindow* win) {
    if (!win || !win->webview || !win->controller) return;
    HWND hwnd = win->hwnd;
    ComPtr<ICoreWebView2> view = win->webview;
    ComPtr<ICoreWebView2Controller> ctrl = win->controller;

    ComPtr<ICoreWebView2Controller4> controller4;
    if (SUCCEEDED(ctrl.As(&controller4))) controller4->put_AllowExternalDrop(TRUE);

    ComPtr<ICoreWebView2Settings> settings;
    if (SUCCEEDED(view->get_Settings(&settings))) {
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_AreDefaultContextMenusEnabled(FALSE);
        settings->put_AreDevToolsEnabled(EnvVar(L"OPALE_DEVTOOLS").empty() ? FALSE : TRUE);
        ComPtr<ICoreWebView2Settings3> settings3;
        if (SUCCEEDED(settings.As(&settings3))) settings3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
    }

    EventRegistrationToken token{};
    ComPtr<ICoreWebView2_4> downloads;
    if (SUCCEEDED(view.As(&downloads))) {
        downloads->add_DownloadStarting(
            Callback<ICoreWebView2DownloadStartingEventHandler>(
                [hwnd](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* args) -> HRESULT {
                    LPWSTR suggested = nullptr;
                    args->get_ResultFilePath(&suggested);
                    std::wstring name = suggested ? suggested : L"Moodboard.png";
                    if (suggested) CoTaskMemFree(suggested);
                    size_t slash = name.find_last_of(L"\\/");
                    if (slash != std::wstring::npos) name = name.substr(slash + 1);
                    ComPtr<IFileSaveDialog> dialog;
                    if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)))) {
                        args->put_Cancel(TRUE); return S_OK;
                    }
                    dialog->SetTitle(L"Enregistrer sous");
                    dialog->SetFileName(name.c_str());
                    DWORD flags = 0; dialog->GetOptions(&flags);
                    dialog->SetOptions(flags | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST);
                    size_t dot = name.find_last_of(L'.');
                    std::wstring extension = dot == std::wstring::npos ? L"" : name.substr(dot + 1);
                    std::wstring pattern = extension.empty() ? L"*.*" : L"*." + extension;
                    COMDLG_FILTERSPEC filters[] = { {L"Fichier exporté", pattern.c_str()}, {L"Tous les fichiers", L"*.*"} };
                    dialog->SetFileTypes(2, filters);
                    if (!extension.empty()) dialog->SetDefaultExtension(extension.c_str());
                    if (FAILED(dialog->Show(hwnd))) { args->put_Cancel(TRUE); args->put_Handled(TRUE); return S_OK; }
                    ComPtr<IShellItem> destination;
                    LPWSTR target = nullptr;
                    if (SUCCEEDED(dialog->GetResult(&destination)) && SUCCEEDED(destination->GetDisplayName(SIGDN_FILESYSPATH, &target))) {
                        args->put_ResultFilePath(target);
                        args->put_Handled(TRUE);
                        CoTaskMemFree(target);
                    } else args->put_Cancel(TRUE);
                    return S_OK;
                }).Get(), &token);
    }

    view->add_NewWindowRequested(
        Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                LPWSTR uri = nullptr;
                if (SUCCEEDED(args->get_Uri(&uri)) && uri) { OpenExternally(uri); CoTaskMemFree(uri); }
                args->put_Handled(TRUE);
                return S_OK;
            }).Get(), &token);

    view->add_NavigationStarting(
        Callback<ICoreWebView2NavigationStartingEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                LPWSTR uri = nullptr;
                if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                    std::wstring target(uri);
                    CoTaskMemFree(uri);
                    if (!IsAppUri(target)) { args->put_Cancel(TRUE); OpenExternally(target); }
                }
                return S_OK;
            }).Get(), &token);

    if (win->isMain) {
        view->add_DocumentTitleChanged(
            Callback<ICoreWebView2DocumentTitleChangedEventHandler>(
                [hwnd](ICoreWebView2* sender, IUnknown*) -> HRESULT {
                    LPWSTR title = nullptr;
                    if (SUCCEEDED(sender->get_DocumentTitle(&title)) && title) {
                        SetWindowTextW(hwnd, *title ? title : WINDOW_TITLE);
                        CoTaskMemFree(title);
                    }
                    return S_OK;
                }).Get(), &token);
    }

    view->add_PermissionRequested(
        Callback<ICoreWebView2PermissionRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
                COREWEBVIEW2_PERMISSION_KIND kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                LPWSTR uri = nullptr;
                args->get_PermissionKind(&kind);
                bool own = SUCCEEDED(args->get_Uri(&uri)) && uri && IsAppUri(uri);
                if (uri) CoTaskMemFree(uri);
                args->put_State(own && kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
                    ? COREWEBVIEW2_PERMISSION_STATE_ALLOW : COREWEBVIEW2_PERMISSION_STATE_DENY);
                return S_OK;
            }).Get(), &token);

    view->add_WindowCloseRequested(
        Callback<ICoreWebView2WindowCloseRequestedEventHandler>(
            [hwnd](ICoreWebView2*, IUnknown*) -> HRESULT { PostMessageW(hwnd, WM_CLOSE, 0, 0); return S_OK; }).Get(), &token);

    bool isMain = win->isMain;
    view->add_WebMessageReceived(
        Callback<ICoreWebView2WebMessageReceivedEventHandler>(
            [hwnd, isMain](ICoreWebView2* sender, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                LPWSTR source = nullptr;
                if (FAILED(args->get_Source(&source)) || !source) return S_OK;
                const bool own = IsAppUri(source);
                CoTaskMemFree(source);
                if (!own) return S_OK;
                LPWSTR value = nullptr;
                if (SUCCEEDED(args->TryGetWebMessageAsString(&value)) && value) {
                    const std::wstring msg(value);
                    CoTaskMemFree(value);
                    size_t first = msg.find_first_not_of(L" \t\r\n");
                    if (first != std::wstring::npos && msg[first] == L'{') {
                        HandleJsonMessage(hwnd, sender, WideToUtf8(msg.substr(first)));
                    } else if (isMain) {
                        HandlePinterestCommand(hwnd, sender, msg);
                    }
                }
                return S_OK;
            }).Get(), &token);
}

static std::string SerializeWindowInfo(const OpaleWindow* win) {
    RECT rc = {};
    if (win->hwnd && IsWindow(win->hwnd)) GetWindowRect(win->hwnd, &rc);
    return std::string("{\"id\":") + JsonEscapeWide(win->id) +
        ",\"kind\":" + JsonEscapeWide(win->kind) +
        ",\"url\":" + JsonEscapeWide(win->url) +
        ",\"title\":" + JsonEscapeWide(win->title) +
        ",\"isMain\":" + (win->isMain ? "true" : "false") +
        ",\"topmost\":" + (win->topmost ? "true" : "false") +
        ",\"frameless\":" + (win->frameless ? "true" : "false") +
        ",\"clickThrough\":" + (win->clickThrough ? "true" : "false") +
        ",\"transparentBg\":" + (win->transparentBg ? "true" : "false") +
        ",\"skipTaskbar\":" + (win->skipTaskbar ? "true" : "false") +
        ",\"opacity\":" + std::to_string(win->opacity) +
        ",\"x\":" + std::to_string(rc.left) +
        ",\"y\":" + std::to_string(rc.top) +
        ",\"w\":" + std::to_string(rc.right - rc.left) +
        ",\"h\":" + std::to_string(rc.bottom - rc.top) + "}";
}

static void HandleWindowOpen(ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    if (!g_env) {
        ReplyError(caller, reqId, "Environnement WebView2 non initialisé.");
        return;
    }

    const JsonValue* urlV = ReqParam(req, "url");
    std::wstring rawUrl = urlV ? urlV->asWide() : L"";
    std::wstring fullUrl;
    if (rawUrl.size() >= 1 && rawUrl[0] == L'/' && (rawUrl.size() == 1 || rawUrl[1] != L'/')) {
        fullUrl = g_origin + rawUrl;
    } else if (IsAppUri(rawUrl)) {
        fullUrl = rawUrl;
    } else {
        ReplyError(caller, reqId, "URL de fenêtre invalide (doit être relative à Opale).");
        return;
    }

    std::wstring id = ReqParam(req, "id") ? ReqParam(req, "id")->asWide() : L"";
    if (id.empty()) id = L"win-" + std::to_wstring(g_nextWindowSeq++);
    if (id == L"main") {
        ReplyError(caller, reqId, "Identifiant de fenêtre réservé.");
        return;
    }

    if (auto it = g_windows.find(id); it != g_windows.end() && it->second->hwnd && IsWindow(it->second->hwnd)) {
        HWND existing = it->second->hwnd;
        if (IsIconic(existing) || !IsWindowVisible(existing)) ShowWindow(existing, SW_RESTORE);
        SetForegroundWindow(existing);
        ReplyOk(caller, reqId, "\"id\":" + JsonEscapeWide(id) + ",\"reused\":true");
        return;
    }

    auto win = std::make_unique<OpaleWindow>();
    win->id = id;
    win->kind = ReqParam(req, "kind") ? ReqParam(req, "kind")->asWide(L"secondary") : L"secondary";
    win->url = fullUrl;
    win->title = ReqParam(req, "title") ? ReqParam(req, "title")->asWide(L"Opale") : L"Opale";
    win->isMain = false;
    win->frameless = ReqParam(req, "frameless") ? ReqParam(req, "frameless")->asBool(false) : false;
    win->topmost = ReqParam(req, "topmost") ? ReqParam(req, "topmost")->asBool(false) : false;
    win->clickThrough = ReqParam(req, "clickThrough") ? ReqParam(req, "clickThrough")->asBool(false) : false;
    win->transparentBg = ReqParam(req, "transparentBg") ? ReqParam(req, "transparentBg")->asBool(false) : false;
    win->skipTaskbar = ReqParam(req, "skipTaskbar") ? ReqParam(req, "skipTaskbar")->asBool(false) : false;
    win->opacity = ReqParam(req, "opacity") ? std::clamp(ReqParam(req, "opacity")->asDouble(1.0), 0.05, 1.0) : 1.0;
    if (const JsonValue* v = ReqParam(req, "frameColor")) ParseHexColor(v->asString(), win->frameColor);

    bool hasPos = ReqParam(req, "x") != nullptr && ReqParam(req, "y") != nullptr;
    int x = ReqParam(req, "x") ? ReqParam(req, "x")->asInt(100) : 100;
    int y = ReqParam(req, "y") ? ReqParam(req, "y")->asInt(100) : 100;
    int w = ReqParam(req, "w") ? ReqParam(req, "w")->asInt(900) : 900;
    int h = ReqParam(req, "h") ? ReqParam(req, "h")->asInt(650) : 650;
    ValidateMonitorRect(x, y, w, h, hasPos);

    DWORD style = win->frameless
        ? (WS_POPUP | WS_THICKFRAME | WS_CLIPCHILDREN | WS_CLIPSIBLINGS)
        : (WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN);
    DWORD exStyle = WS_EX_LAYERED;
    if (win->topmost) exStyle |= WS_EX_TOPMOST;
    if (win->skipTaskbar) exStyle |= WS_EX_TOOLWINDOW;
    if (win->clickThrough) exStyle |= WS_EX_TRANSPARENT;

    HWND hwnd = CreateWindowExW(exStyle, SUBWINDOW_CLASS, win->title.c_str(), style,
        x, y, w, h, nullptr, nullptr, GetModuleHandleW(nullptr), win.get());
    if (!hwnd) {
        ReplyError(caller, reqId, "Impossible de créer la fenêtre.");
        return;
    }
    win->hwnd = hwnd;

    BOOL dark = TRUE;
    DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
    COLORREF caption = RGB(0x13, 0x12, 0x18);
    COLORREF textCol = RGB(0xc6, 0xc3, 0xd3);
    DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, &caption, sizeof(caption));
    DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR, &textCol, sizeof(textCol));

    ApplyWindowAttributes(win.get());
    ShowWindow(hwnd, SW_SHOWNORMAL);
    UpdateWindow(hwnd);

    g_windows[id] = std::move(win);

    std::wstring ridW = Utf8ToWide(reqId);
    HRESULT hr = g_env->CreateCoreWebView2Controller(hwnd,
        Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [callerPtr = ComPtr<ICoreWebView2>(caller), id, targetHwnd = hwnd, ridW](HRESULT result, ICoreWebView2Controller* controller) -> HRESULT {
                std::string rid = WideToUtf8(ridW);
                auto it = g_windows.find(id);
                if (it == g_windows.end() || it->second->hwnd != targetHwnd || !IsWindow(targetHwnd)) {
                    if (controller) controller->Close();
                    ReplyError(callerPtr.Get(), rid, "Fenêtre fermée avant l'initialisation.");
                    return S_OK;
                }
                OpaleWindow* wptr = it->second.get();
                if (FAILED(result) || !controller) {
                    DestroyWindow(wptr->hwnd);
                    ReplyError(callerPtr.Get(), rid, "Échec d'initialisation WebView2.");
                    return S_OK;
                }
                wptr->controller = controller;
                if (FAILED(controller->get_CoreWebView2(&wptr->webview))) {
                    DestroyWindow(wptr->hwnd);
                    ReplyError(callerPtr.Get(), rid, "WebView2 introuvable.");
                    return S_OK;
                }

                wptr->controller->put_Bounds(WebViewBoundsForWindow(wptr->hwnd, wptr));
                ApplyWindowAttributes(wptr);
                AttachCommonWebViewHandlers(wptr);
                wptr->webview->Navigate(wptr->url.c_str());
                wptr->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                ReplyOk(callerPtr.Get(), rid, "\"id\":" + JsonEscapeWide(id) + ",\"window\":" + SerializeWindowInfo(wptr));
                return S_OK;
            }).Get());

    if (FAILED(hr)) {
        DestroyWindow(hwnd);
        ReplyError(caller, reqId, "Impossible de créer le contrôleur WebView2.");
    }
}

static OpaleWindow* ResolveTargetWindow(ICoreWebView2* caller, const JsonValue& req) {
    const JsonValue* idV = ReqParam(req, "id");
    std::wstring id = idV ? idV->asWide() : L"";
    if (id.empty() || id == L"self") return FindWindowByWebView(caller);
    auto it = g_windows.find(id);
    return it != g_windows.end() ? it->second.get() : nullptr;
}

static void HandleWindowUpdate(ICoreWebView2* caller, const std::string& reqId, const JsonValue& req) {
    OpaleWindow* win = ResolveTargetWindow(caller, req);
    if (!win || !win->hwnd || !IsWindow(win->hwnd)) {
        ReplyError(caller, reqId, "Fenêtre introuvable.");
        return;
    }

    if (const JsonValue* v = ReqParam(req, "title")) {
        win->title = v->asWide(win->title);
        SetWindowTextW(win->hwnd, win->title.c_str());
    }
    bool styleChanged = false;
    if (const JsonValue* v = ReqParam(req, "topmost")) { win->topmost = v->asBool(win->topmost); styleChanged = true; }
    if (const JsonValue* v = ReqParam(req, "frameless")) { if (!win->isMain) { win->frameless = v->asBool(win->frameless); styleChanged = true; } }
    if (const JsonValue* v = ReqParam(req, "clickThrough")) {
        const bool next = v->asBool(win->clickThrough);
        if (next != win->clickThrough) win->clickThroughInteractive = false;
        win->clickThrough = next;
        styleChanged = true;
    }
    if (const JsonValue* v = ReqParam(req, "unlockRegion")) {
        if (v->type == JsonValue::Object) {
            const JsonValue* x = v->get("x");
            const JsonValue* y = v->get("y");
            const JsonValue* width = v->get("width");
            const JsonValue* height = v->get("height");
            win->unlockX = std::clamp(x ? x->asDouble() : 0.0, 0.0, 1.0);
            win->unlockY = std::clamp(y ? y->asDouble() : 0.0, 0.0, 1.0);
            win->unlockW = std::clamp(width ? width->asDouble() : 0.0, 0.0, 1.0 - win->unlockX);
            win->unlockH = std::clamp(height ? height->asDouble() : 0.0, 0.0, 1.0 - win->unlockY);
            win->unlockRegionValid = win->unlockW > 0.0 && win->unlockH > 0.0;
        } else {
            win->unlockRegionValid = false;
        }
    }
    if (const JsonValue* v = ReqParam(req, "transparentBg")) { if (!win->isMain) { win->transparentBg = v->asBool(win->transparentBg); styleChanged = true; } }
    if (const JsonValue* v = ReqParam(req, "skipTaskbar")) { if (!win->isMain) { win->skipTaskbar = v->asBool(win->skipTaskbar); styleChanged = true; } }
    if (const JsonValue* v = ReqParam(req, "opacity")) { win->opacity = std::clamp(v->asDouble(win->opacity), 0.05, 1.0); styleChanged = true; }
    if (const JsonValue* v = ReqParam(req, "frameColor")) { if (ParseHexColor(v->asString(), win->frameColor)) styleChanged = true; }

    bool moveOrSize = ReqParam(req, "x") || ReqParam(req, "y") || ReqParam(req, "w") || ReqParam(req, "h");
    if (moveOrSize) {
        RECT cur;
        GetWindowRect(win->hwnd, &cur);
        int x = ReqParam(req, "x") ? ReqParam(req, "x")->asInt(cur.left) : cur.left;
        int y = ReqParam(req, "y") ? ReqParam(req, "y")->asInt(cur.top) : cur.top;
        int w = ReqParam(req, "w") ? ReqParam(req, "w")->asInt(cur.right - cur.left) : (cur.right - cur.left);
        int h = ReqParam(req, "h") ? ReqParam(req, "h")->asInt(cur.bottom - cur.top) : (cur.bottom - cur.top);
        ValidateMonitorRect(x, y, w, h, true);
        SetWindowPos(win->hwnd, nullptr, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    }

    if (const JsonValue* v = ReqParam(req, "visible")) {
        ShowWindow(win->hwnd, v->asBool(true) ? SW_SHOW : SW_HIDE);
    }

    if (styleChanged) ApplyWindowAttributes(win);
    ReplyOk(caller, reqId, "\"window\":" + SerializeWindowInfo(win));
}

static void HandleJsonMessage(HWND hwnd, ICoreWebView2* sender, const std::string& utf8Msg) {
    JsonValue req;
    JsonParser parser(utf8Msg);
    if (!parser.parse(req) || req.type != JsonValue::Object) return;

    std::string reqId = ReqIdField(req);
    const JsonValue* typeV = req.get("type");
    std::string type = typeV ? typeV->asString() : "";
    if (type.empty()) {
        ReplyError(sender, reqId, "Type de message manquant.");
        return;
    }

    if (type == "bridge:hello") {
        OpaleWindow* self = FindWindowByWebView(sender);
        std::wstring wid = self ? self->id : L"main";
        std::string caps = "\"windowId\":" + JsonEscapeWide(wid) +
            ",\"capabilities\":{\"windows\":true,\"topmost\":true,\"opacity\":true,\"clickThrough\":true,"
            "\"transparentBg\":true,\"globalHotkeys\":true,\"clipboardMonitor\":true,\"screenPicker\":true,"
            "\"shellOpen\":true,\"webPanel\":true,\"filePicker\":true}";
        ReplyOk(sender, reqId, caps);
        return;
    }
    if (type == "window:open") {
        HandleWindowOpen(sender, reqId, req);
        return;
    }
    if (type == "window:update") {
        HandleWindowUpdate(sender, reqId, req);
        return;
    }
    if (type == "window:close") {
        OpaleWindow* target = ResolveTargetWindow(sender, req);
        if (!target || !target->hwnd) { ReplyError(sender, reqId, "Fenêtre introuvable."); return; }
        ReplyOk(sender, reqId);
        PostMessageW(target->hwnd, WM_CLOSE, 0, 0);
        return;
    }
    if (type == "window:focus") {
        OpaleWindow* target = ResolveTargetWindow(sender, req);
        if (!target || !target->hwnd) { ReplyError(sender, reqId, "Fenêtre introuvable."); return; }
        if (IsIconic(target->hwnd) || !IsWindowVisible(target->hwnd)) ShowWindow(target->hwnd, SW_RESTORE);
        SetForegroundWindow(target->hwnd);
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "window:list") {
        std::string arr = "[";
        bool first = true;
        for (const auto& kv : g_windows) {
            if (!first) arr.push_back(',');
            first = false;
            arr += SerializeWindowInfo(kv.second.get());
        }
        arr.push_back(']');
        ReplyOk(sender, reqId, "\"windows\":" + arr);
        return;
    }
    if (type == "window:startDrag") {
        OpaleWindow* target = ResolveTargetWindow(sender, req);
        HWND dragHwnd = target ? target->hwnd : hwnd;
        if (!dragHwnd || !IsWindow(dragHwnd)) { ReplyError(sender, reqId, "Fenêtre introuvable."); return; }
        if ((GetKeyState(VK_LBUTTON) & 0x8000) == 0) {
            ReplyOk(sender, reqId, "\"ignored\":true");
            return;
        }
        ReplyOk(sender, reqId);
        ReleaseCapture();
        SendMessageW(dragHwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        return;
    }
    if (type == "window:unlockAll") {
        UnlockAllClickThrough();
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "clipboard:monitor") {
        const JsonValue* en = ReqParam(req, "enabled");
        bool want = en ? en->asBool(true) : true;
        if (g_mainHwnd && IsWindow(g_mainHwnd)) {
            if (want && !g_clipboardMonitor) {
                g_lastClipboardSeq = GetClipboardSequenceNumber();
                g_clipboardMonitor = AddClipboardFormatListener(g_mainHwnd) != FALSE;
            } else if (!want && g_clipboardMonitor) {
                RemoveClipboardFormatListener(g_mainHwnd);
                g_clipboardMonitor = false;
            }
        }
        ReplyOk(sender, reqId, std::string("\"enabled\":") + (g_clipboardMonitor ? "true" : "false"));
        return;
    }
    if (type == "color:pick") {
        StartScreenColorPicker(sender, reqId, req);
        return;
    }
    if (type == "color:cancel") {
        if (g_picker.active) {
            ComPtr<ICoreWebView2> pickerView = g_picker.requester;
            std::string pickerReqId = g_picker.reqId;
            CleanupColorPicker();
            if (pickerView && !pickerReqId.empty())
                PostJsonToWebView(pickerView.Get(), "{\"reqId\":" + pickerReqId + ",\"ok\":false,\"cancelled\":true}");
        }
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "webpanel:open") {
        OpenOrUpdateWebPanel(sender, reqId, req);
        return;
    }
    if (type == "webpanel:bounds") {
        const JsonValue* bounds = ReqParam(req, "bounds");
        auto coord = [&](const char* k, int defVal) -> int {
            if (bounds && bounds->type == JsonValue::Object && bounds->has(k)) return bounds->get(k)->asInt(defVal);
            if (const JsonValue* v = ReqParam(req, k)) return v->asInt(defVal);
            return defVal;
        };
        int x = coord("x", g_webPanelRect.left);
        int y = coord("y", g_webPanelRect.top);
        int w = coord("w", g_webPanelRect.right - g_webPanelRect.left);
        int h = coord("h", g_webPanelRect.bottom - g_webPanelRect.top);
        g_webPanelRect = { x, y, x + std::max(0, w), y + std::max(0, h) };
        if (const JsonValue* vis = ReqParam(req, "visible")) g_webPanelVisible = vis->asBool(g_webPanelVisible);
        if (g_mainHwnd) ResizeWebPanel(g_mainHwnd);
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "webpanel:navigate") {
        const JsonValue* uv = ReqParam(req, "url");
        std::wstring url = uv ? uv->asWide() : L"";
        if (!IsHttpsUri(url)) { ReplyError(sender, reqId, "Seules les URL https:// sont autorisées."); return; }
        if (g_webPanel) g_webPanel->Navigate(url.c_str());
        else g_webPanelPendingUrl = url;
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "webpanel:action") {
        const JsonValue* av = ReqParam(req, "action");
        std::string act = av ? av->asString() : "";
        if (g_webPanel) {
            if (act == "back") g_webPanel->GoBack();
            else if (act == "forward") g_webPanel->GoForward();
            else if (act == "reload") g_webPanel->Reload();
            else if (act == "stop") g_webPanel->Stop();
        }
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "webpanel:close") {
        CloseWebPanel();
        ReplyOk(sender, reqId);
        return;
    }
    if (type == "dialog:pickFile") {
        HandlePickFile(hwnd, sender, reqId, req);
        return;
    }
    if (type == "dialog:pickFolder") {
        HandlePickFolder(hwnd, sender, reqId, req);
        return;
    }
    if (type == "shell:open") {
        HandleShellOpen(sender, reqId, req);
        return;
    }

    ReplyError(sender, reqId, "Commande inconnue : " + type);
}

// =====================================================================
//  Window Procedures (Main & Secondary)
// =====================================================================
// GDI leaves the alpha channel at 0, which DWM glass (transparent mode) would
// show as see-through: copy an opaque pixel instead so the frame stays solid.
static void FillOpaque(HDC hdc, const RECT& rc, COLORREF color) {
    if (rc.right <= rc.left || rc.bottom <= rc.top) return;
    BITMAPINFO bmi{};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = 1;
    bmi.bmiHeader.biHeight = 1;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    const uint32_t pixel = 0xFF000000u | (GetRValue(color) << 16) | (GetGValue(color) << 8) | GetBValue(color);
    StretchDIBits(hdc, rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top,
        0, 0, 1, 1, &pixel, &bmi, DIB_RGB_COLORS, SRCCOPY);
}

static void PaintReferenceFrame(HWND hwnd, HDC hdc, const OpaleWindow* win) {
    RECT rc{};
    GetClientRect(hwnd, &rc);
    const int edge = FramelessResizeInset(hwnd, win);
    const int top = FramelessTopInset(hwnd, win);
    const COLORREF color = win->frameColor;
    FillOpaque(hdc, RECT{ rc.left, rc.top, rc.right, rc.top + top }, color);
    FillOpaque(hdc, RECT{ rc.left, rc.top + top, rc.left + edge, rc.bottom }, color);
    FillOpaque(hdc, RECT{ rc.right - edge, rc.top + top, rc.right, rc.bottom }, color);
    FillOpaque(hdc, RECT{ rc.left + edge, rc.bottom - edge, rc.right - edge, rc.bottom }, color);
    // Grip in the middle of the top band, a darker shade of the frame.
    const UINT dpi = GetDpiForWindow(hwnd);
    const int gripW = MulDiv(46, dpi, 96), gripH = std::max(2, MulDiv(3, dpi, 96)), gap = std::max(2, MulDiv(4, dpi, 96));
    const COLORREF shade = RGB(GetRValue(color) * 45 / 100, GetGValue(color) * 45 / 100, GetBValue(color) * 45 / 100);
    const int left = (rc.right - rc.left - gripW) / 2;
    const int first = rc.top + (top - (gripH * 2 + gap)) / 2;
    for (int line = 0; line < 2; ++line) {
        const int y = first + line * (gripH + gap);
        FillOpaque(hdc, RECT{ left, y, left + gripW, y + gripH }, shade);
    }
}

static LRESULT CALLBACK SubWndProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(l);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
        return DefWindowProcW(hwnd, msg, w, l);
    }

    OpaleWindow* win = reinterpret_cast<OpaleWindow*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    switch (msg) {
    case WM_NCCALCSIZE:
        if (win && win->frameless && w == TRUE) {
            if (IsZoomed(hwnd)) {
                auto* params = reinterpret_cast<NCCALCSIZE_PARAMS*>(l);
                HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                MONITORINFO mi = { sizeof(mi) };
                if (GetMonitorInfoW(mon, &mi)) {
                    params->rgrc[0] = mi.rcWork;
                }
            }
            return 0;
        }
        break;
    case WM_NCHITTEST:
        if (win && win->frameless && !IsZoomed(hwnd)) {
            POINT pt = { GET_X_LPARAM(l), GET_Y_LPARAM(l) };
            RECT rc;
            GetWindowRect(hwnd, &rc);
            const int resizeBorder = std::max(6, MulDiv(7, GetDpiForWindow(hwnd), 96));
            if (win->kind == L"pureref") {
                // The top band only moves; sizing is left to the sides and bottom.
                if (pt.y < rc.top + FramelessTopInset(hwnd, win)) return HTCAPTION;
                const int corner = MulDiv(PUREREF_CORNER, GetDpiForWindow(hwnd), 96);
                const bool left = pt.x < rc.left + resizeBorder;
                const bool right = pt.x >= rc.right - resizeBorder;
                const bool bottom = pt.y >= rc.bottom - resizeBorder;
                const bool lowCorner = pt.y >= rc.bottom - corner;
                if ((bottom && pt.x < rc.left + corner) || (left && lowCorner)) return HTBOTTOMLEFT;
                if ((bottom && pt.x >= rc.right - corner) || (right && lowCorner)) return HTBOTTOMRIGHT;
                if (left) return HTLEFT;
                if (right) return HTRIGHT;
                if (bottom) return HTBOTTOM;
                return HTCLIENT;
            }
            bool nearLeft   = pt.x >= rc.left && pt.x < rc.left + resizeBorder;
            bool nearRight  = pt.x <= rc.right && pt.x > rc.right - resizeBorder;
            bool nearTop    = pt.y >= rc.top && pt.y < rc.top + resizeBorder;
            bool nearBottom = pt.y <= rc.bottom && pt.y > rc.bottom - resizeBorder;
            if (nearTop && nearLeft) return HTTOPLEFT;
            if (nearTop && nearRight) return HTTOPRIGHT;
            if (nearBottom && nearLeft) return HTBOTTOMLEFT;
            if (nearBottom && nearRight) return HTBOTTOMRIGHT;
            if (nearLeft) return HTLEFT;
            if (nearRight) return HTRIGHT;
            if (nearTop) return HTTOP;
            if (nearBottom) return HTBOTTOM;
            return HTCLIENT;
        }
        break;
    case WM_SETCURSOR:
        if (win && win->kind == L"pureref" && LOWORD(l) == HTCAPTION) {
            SetCursor(LoadCursor(nullptr, IDC_SIZEALL));
            return TRUE;
        }
        break;
    case WM_NCLBUTTONDBLCLK:
        // The band is a handle, not a title bar: never maximise on double-click.
        if (win && win->kind == L"pureref") return 0;
        break;
    case WM_ERASEBKGND:
        if (win && win->frameless) {
            HDC hdc = reinterpret_cast<HDC>(w);
            RECT rc{};
            GetClientRect(hwnd, &rc);
            if (win->transparentBg) {
                FillRect(hdc, &rc, reinterpret_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
                if (win->kind == L"pureref") PaintReferenceFrame(hwnd, hdc, win);
            } else if (win->kind == L"pureref") {
                HBRUSH bg = CreateSolidBrush(RGB(0x1e, 0x1d, 0x25));
                FillRect(hdc, &rc, bg);
                DeleteObject(bg);
                PaintReferenceFrame(hwnd, hdc, win);
            } else {
                HBRUSH bg = CreateSolidBrush(RGB(0x1e, 0x1d, 0x25));
                FillRect(hdc, &rc, bg);
                DeleteObject(bg);
                HBRUSH edge = CreateSolidBrush(RGB(0x5c, 0x59, 0x6d));
                for (int thickness = 0; thickness < 3; ++thickness) {
                    FrameRect(hdc, &rc, edge);
                    InflateRect(&rc, -1, -1);
                }
                DeleteObject(edge);
            }
            return 1;
        }
        break;
    case WM_SIZE:
        if (win && win->controller) {
            win->controller->put_Bounds(WebViewBoundsForWindow(hwnd, win));
        }
        if (win && win->frameless) InvalidateRect(hwnd, nullptr, TRUE);
        return 0;
    case WM_MOVE:
        if (win && win->controller) win->controller->NotifyParentWindowPositionChanged();
        return 0;
    case WM_SETFOCUS:
        if (win && win->controller) win->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        return 0;
    case WM_DPICHANGED: {
        RECT* prc = reinterpret_cast<RECT*>(l);
        SetWindowPos(hwnd, nullptr, prc->left, prc->top, prc->right - prc->left, prc->bottom - prc->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_CLOSE:
        DestroyWindow(hwnd);
        return 0;
    case WM_DESTROY: {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        if (win) {
            std::wstring closedId = win->id;
            if (win->controller) win->controller->Close();
            win->webview.Reset();
            win->controller.Reset();
            win->hwnd = nullptr;
            g_windows.erase(closedId);
            EmitToMain("{\"event\":\"window:closed\",\"id\":" + JsonEscapeWide(closedId) + "}");
        }
        return 0;
    }
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
    case WM_SIZE:
        ResizeMainWebViews(hwnd);
        return 0;
    case WM_MOVE:
        if (OpaleWindow* main = MainWindow()) {
            if (main->controller) main->controller->NotifyParentWindowPositionChanged();
        }
        if (g_pinterestController) g_pinterestController->NotifyParentWindowPositionChanged();
        if (g_webPanelController) g_webPanelController->NotifyParentWindowPositionChanged();
        return 0;
    case WM_SETFOCUS:
        if (OpaleWindow* main = MainWindow()) {
            if (main->controller) main->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
        return 0;
    case WM_DPICHANGED: {
        RECT* prc = reinterpret_cast<RECT*>(l);
        SetWindowPos(hwnd, nullptr, prc->left, prc->top, prc->right - prc->left, prc->bottom - prc->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_HOTKEY: {
        switch (w) {
        case HK_FLOATING_NOTE:
            EmitToMain("{\"event\":\"hotkey:triggered\",\"action\":\"floating-note:new\"}");
            break;
        case HK_UNLOCK_ALL:
            UnlockAllClickThrough();
            EmitToMain("{\"event\":\"hotkey:triggered\",\"action\":\"pureref:unlock-all\"}");
            break;
        case HK_COLOR_PICK:
            EmitToMain("{\"event\":\"hotkey:triggered\",\"action\":\"color:pick\"}");
            break;
        case HK_DROPZONE:
            EmitToMain("{\"event\":\"hotkey:triggered\",\"action\":\"dropzone:toggle\"}");
            break;
        }
        return 0;
    }
    case WM_CLIPBOARDUPDATE:
        HandleClipboardUpdate();
        return 0;
    case WM_CLOSE:
        SavePlacement(hwnd);
        DestroyWindow(hwnd);
        return 0;
    case WM_DESTROY: {
        CleanupColorPicker();
        UnregisterHotKey(hwnd, HK_FLOATING_NOTE);
        UnregisterHotKey(hwnd, HK_UNLOCK_ALL);
        UnregisterHotKey(hwnd, HK_COLOR_PICK);
        UnregisterHotKey(hwnd, HK_DROPZONE);
        if (g_clipboardMonitor) {
            RemoveClipboardFormatListener(hwnd);
            g_clipboardMonitor = false;
        }

        // Destroy all secondary windows first (collect HWNDs to avoid iterator invalidation).
        std::vector<HWND> secondaryHwnds;
        for (auto& kv : g_windows) {
            if (!kv.second->isMain && kv.second->hwnd && IsWindow(kv.second->hwnd)) {
                secondaryHwnds.push_back(kv.second->hwnd);
            }
        }
        for (HWND sh : secondaryHwnds) DestroyWindow(sh);

        CloseWebPanel();

        if (g_pinterestController) g_pinterestController->Close();
        g_pinterest.Reset();
        g_pinterestController.Reset();

        if (OpaleWindow* main = MainWindow()) {
            if (main->controller) main->controller->Close();
            main->webview.Reset();
            main->controller.Reset();
            main->hwnd = nullptr;
        }
        g_windows.clear();
        g_env.Reset();
        g_mainHwnd = nullptr;
        PostQuitMessage(0);
        return 0;
    }
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

// =====================================================================
//  Entry Point
// =====================================================================
int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, PWSTR, int) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    HANDLE mutex = CreateMutexW(nullptr, TRUE, INSTANCE_MUTEX);
    if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND existing = FindWindowW(WINDOW_CLASS, nullptr);
        if (existing) {
            if (IsIconic(existing) || !IsWindowVisible(existing)) ShowWindow(existing, SW_RESTORE);
            SetForegroundWindow(existing);
        }
        CloseHandle(mutex);
        return 0;
    }

    WSADATA wsa;
    WSAStartup(MAKEWORD(2, 2), &wsa);
    int port = ResolveServer();
    WSACleanup();
    if (!port) {
        MessageBoxW(nullptr,
            L"Le serveur d'Opale n'a pas démarré.\n\nVérifiez que opale-server.exe se trouve à côté de l'application (ou que Node.js est installé pour une version de développement).",
            WINDOW_TITLE, MB_ICONERROR | MB_OK);
        if (g_job) CloseHandle(g_job);
        if (mutex) { ReleaseMutex(mutex); CloseHandle(mutex); }
        return 1;
    }
    g_origin = L"http://127.0.0.1:" + std::to_wstring(port);

    HICON appIcon = LoadIconW(hInst, MAKEINTRESOURCEW(1));
    HBRUSH mainBgBrush = CreateSolidBrush(RGB(0x13, 0x12, 0x18));

    WNDCLASSW wc = {};
    wc.lpfnWndProc   = WndProc;
    wc.hInstance     = hInst;
    wc.lpszClassName = WINDOW_CLASS;
    wc.hCursor       = LoadCursor(nullptr, IDC_ARROW);
    wc.hIcon         = appIcon;
    wc.hbrBackground = mainBgBrush;
    RegisterClassW(&wc);

    WNDCLASSW swc = {};
    swc.lpfnWndProc   = SubWndProc;
    swc.hInstance     = hInst;
    swc.lpszClassName = SUBWINDOW_CLASS;
    swc.hCursor       = LoadCursor(nullptr, IDC_ARROW);
    swc.hIcon         = appIcon;
    swc.hbrBackground = reinterpret_cast<HBRUSH>(GetStockObject(BLACK_BRUSH));
    RegisterClassW(&swc);

    HWND hwnd = CreateWindowExW(0, WINDOW_CLASS, WINDOW_TITLE, WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT, 1320, 860, nullptr, nullptr, hInst, nullptr);
    g_mainHwnd = hwnd;

    auto mainWin = std::make_unique<OpaleWindow>();
    mainWin->id = L"main";
    mainWin->kind = L"main";
    mainWin->url = g_origin;
    mainWin->title = WINDOW_TITLE;
    mainWin->hwnd = hwnd;
    mainWin->isMain = true;
    g_windows[L"main"] = std::move(mainWin);
    InstallClickThroughMouseHook();

    BOOL dark = TRUE;
    DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
    COLORREF caption = RGB(0x13, 0x12, 0x18);
    COLORREF text = RGB(0xc6, 0xc3, 0xd3);
    DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, &caption, sizeof(caption));
    DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR, &text, sizeof(text));

    // Global hotkeys (non-fatal if another app already claimed one)
    RegisterHotKey(hwnd, HK_FLOATING_NOTE, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'N');
    RegisterHotKey(hwnd, HK_UNLOCK_ALL,    MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'T');
    RegisterHotKey(hwnd, HK_COLOR_PICK,    MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'C');
    RegisterHotKey(hwnd, HK_DROPZONE,      MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'D');

    if (!RestorePlacement(hwnd)) ShowWindow(hwnd, SW_SHOWNORMAL);
    UpdateWindow(hwnd);

    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    std::wstring userData = WebViewDataDir();
    CreateCoreWebView2EnvironmentWithOptions(nullptr, userData.c_str(), nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [hwnd](HRESULT, ICoreWebView2Environment* env) -> HRESULT {
                if (!IsWindow(hwnd) || !MainWindow()) return S_OK;
                if (!env) {
                    MessageBoxW(hwnd, L"Microsoft Edge WebView2 est introuvable sur ce PC.\nInstallez le runtime WebView2 puis relancez Opale.", WINDOW_TITLE, MB_ICONERROR | MB_OK);
                    PostMessageW(hwnd, WM_CLOSE, 0, 0);
                    return S_OK;
                }
                g_env = env;
                env->CreateCoreWebView2Controller(hwnd,
                    Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                        [hwnd](HRESULT, ICoreWebView2Controller* controller) -> HRESULT {
                            OpaleWindow* main = MainWindow();
                            if (!IsWindow(hwnd) || !main || main->hwnd != hwnd) {
                                if (controller) controller->Close();
                                return S_OK;
                            }
                            if (!controller) return S_OK;
                            main->controller = controller;
                            main->controller->get_CoreWebView2(&main->webview);

                            ComPtr<ICoreWebView2Controller2> controller2;
                            if (SUCCEEDED(main->controller.As(&controller2))) {
                                COREWEBVIEW2_COLOR background = { 255, 0x1e, 0x1d, 0x25 };
                                controller2->put_DefaultBackgroundColor(background);
                            }

                            AttachCommonWebViewHandlers(main);
                            ResizeMainWebViews(hwnd);
                            main->webview->Navigate(g_origin.c_str());
                            main->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                            return S_OK;
                        }).Get());
                return S_OK;
            }).Get());

    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    if (g_clickThroughMouseHook) {
        UnhookWindowsHookEx(g_clickThroughMouseHook);
        g_clickThroughMouseHook = nullptr;
    }
    g_pinterest.Reset();
    g_pinterestController.Reset();
    g_webPanel.Reset();
    g_webPanelController.Reset();
    g_windows.clear();
    g_env.Reset();
    UnregisterClassW(WINDOW_CLASS, hInst);
    UnregisterClassW(SUBWINDOW_CLASS, hInst);
    if (mainBgBrush) DeleteObject(mainBgBrush);
    if (g_job) CloseHandle(g_job);
    if (g_serverPid && ReadInstance().pid == g_serverPid) DeleteFileW((OpaleHome() + L"\\instance.json").c_str());
    if (mutex) { ReleaseMutex(mutex); CloseHandle(mutex); }
    CoUninitialize();
    return 0;
}
