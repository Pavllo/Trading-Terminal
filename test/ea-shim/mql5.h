// Just enough of the MQL5 runtime to compile the Expert Advisors as C++ and run them against the real
// service. It checks logic and protocol, not MetaEditor's own rules, so a real compile is still needed.
#pragma once
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <set>
#include <string>
#include <thread>
#include <type_traits>
#include <vector>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#define input static
typedef unsigned int uint; typedef unsigned char uchar; typedef unsigned short ushort; typedef unsigned long ulong;

struct datetime { long v; datetime(long x = 0) : v(x) {} operator long() const { return v; } };

struct string {
  std::string s;
  string() {} string(const char *c) : s(c) {} string(std::string c) : s(std::move(c)) {}
  string &operator+=(const string &o) { s += o.s; return *this; }
};
inline string operator+(const string &a, const string &b) { return string(a.s + b.s); }
inline bool operator==(const string &a, const string &b) { return a.s == b.s; }
inline bool operator!=(const string &a, const string &b) { return a.s != b.s; }

// Dynamic array: the build script turns `T name[]` into `Array<T> name`.
template <class T> struct Array {
  std::vector<T> v;
  Array() {} Array(std::initializer_list<T> l) : v(l) {}
  T &operator[](long i) { if (i < 0 || i >= (long)v.size()) { fprintf(stderr, "array out of range\n"); abort(); } return v[i]; }
  const T &operator[](long i) const { return const_cast<Array *>(this)->operator[](i); }
};
template <class T> int ArraySize(const Array<T> &a) { return (int)a.v.size(); }
template <class T> int ArrayResize(Array<T> &a, int n, int = 0) { a.v.resize(n); return n; }

enum { WHOLE_ARRAY = -1, CP_UTF8 = 65001, INIT_SUCCEEDED = 0, INIT_FAILED = 1, INIT_PARAMETERS_INCORRECT = 32767 };
inline string IntegerToString(long n) { return std::to_string(n); }
inline string DoubleToString(double d, int digits) { char b[64]; snprintf(b, 64, "%.*f", digits, d); return b; }
inline long StringToInteger(const string &s) { return atoll(s.s.c_str()); }
inline double StringToDouble(const string &s) { return atof(s.s.c_str()); }
inline int StringLen(const string &s) { return (int)s.s.size(); }
inline int StringFind(const string &s, const string &f, int from = 0) { auto p = s.s.find(f.s, from); return p == std::string::npos ? -1 : (int)p; }
inline string StringSubstr(const string &s, int from, int n = -1) { return from >= (int)s.s.size() ? string() : string(s.s.substr(from, n < 0 ? std::string::npos : n)); }
inline int StringReplace(string &s, const string &a, const string &b) { int n = 0; for (size_t p = 0; (p = s.s.find(a.s, p)) != std::string::npos; p += b.s.size(), n++) s.s.replace(p, a.s.size(), b.s); return n; }
inline bool StringToUpper(string &s) { for (auto &c : s.s) c = toupper(c); return true; }
inline int StringTrimLeft(string &s) { size_t n = s.s.find_first_not_of(" \t"); if (n == std::string::npos) n = s.s.size(); s.s.erase(0, n); return (int)n; }
inline int StringTrimRight(string &s) { size_t old = s.s.size(), n = s.s.find_last_not_of(" \t"); s.s.erase(n == std::string::npos ? 0 : n + 1); return (int)(old - s.s.size()); }
inline int StringSplit(const string &s, ushort sep, Array<string> &out) {
  out.v.clear(); if (s.s.empty()) return 0; size_t a = 0;
  for (;;) { size_t b = s.s.find((char)sep, a); out.v.push_back(s.s.substr(a, b == std::string::npos ? b : b - a)); if (b == std::string::npos) break; a = b + 1; }
  return (int)out.v.size();
}
inline int StringToCharArray(const string &s, Array<char> &a, int, int, uint) { a.v.assign(s.s.begin(), s.s.end()); a.v.push_back(0); return (int)a.v.size(); }
inline string CharArrayToString(const Array<char> &a, int, int, uint) { return std::string(a.v.begin(), a.v.end()); }
#define MathMin(a, b) std::min<double>(a, b)
#define MathMax(a, b) std::max<double>(a, b)
#define MathAbs(a) std::fabs(a)
#define MathFloor(a) std::floor(a)
#define MathRound(a) std::round(a)
inline double NormalizeDouble(double d, int n) { double p = std::pow(10, n); return std::round(d * p) / p; }

inline ulong GetTickCount64() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
inline int g_error = 0;
inline int GetLastError() { return g_error; }
inline void ResetLastError() { g_error = 0; }
inline bool IsStopped() { return false; }
inline bool EventSetMillisecondTimer(int) { return true; }
inline void EventKillTimer() {}
inline std::string g_comment;
inline string text(const string &s) { return s; }
inline string text(long n) { return IntegerToString(n); }
inline string text(int n) { return IntegerToString(n); }
template <class... A> void Print(A... a) { string s; ((s += text(a)), ...); fprintf(stderr, "[EA] %s\n", s.s.c_str()); }
template <class... A> void Alert(A... a) { Print(string("ALERT "), a...); }
template <class... A> void Comment(A... a) { string s; ((s += text(a)), ...); g_comment = s.s; }

// Files below MQL5/Files, which is the folder MT5_FILES here.
enum { FILE_READ = 1, FILE_WRITE = 2, FILE_BIN = 4, FILE_REWRITE = 512, INVALID_HANDLE = -1 };
inline std::string file_path(const string &n) { const char *root = getenv("MT5_FILES"); std::string p = std::string(root ? root : "/nonexistent") + "/" + n.s; for (auto &c : p) if (c == '\\') c = '/'; return p; }
inline std::vector<FILE *> g_files;
inline bool FolderCreate(const string &n) { return mkdir(file_path(n).c_str(), 0755) == 0; }
inline int FileOpen(const string &n, int flags) { FILE *f = fopen(file_path(n).c_str(), flags & FILE_WRITE ? "wb" : "rb"); if (!f) { g_error = 5004; return INVALID_HANDLE; } g_files.push_back(f); return (int)g_files.size() - 1; }
inline void FileClose(int h) { fclose(g_files[h]); }
inline uint FileWriteArray(int h, const Array<char> &a) { return (uint)fwrite(a.v.data(), 1, a.v.size(), g_files[h]); }
inline uint FileReadArray(int h, Array<char> &a) { a.v.clear(); char buf[65536]; size_t n; while ((n = fread(buf, 1, sizeof buf, g_files[h])) > 0) a.v.insert(a.v.end(), buf, buf + n); return (uint)a.v.size(); }
inline bool FileIsExist(const string &n) { return access(file_path(n).c_str(), F_OK) == 0; }
inline bool FileDelete(const string &n) { return unlink(file_path(n).c_str()) == 0; }
inline bool FileMove(const string &a, int, const string &b, int) { return rename(file_path(a).c_str(), file_path(b).c_str()) == 0; }
inline void Sleep(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

// A blocking HTTP POST, like WebRequest. The service being down returns -1.
inline int WebRequest(const string &, const string &url, const string &headers, int timeout, const Array<char> &data, Array<char> &result, string &) {
  std::string u = url.s.substr(7); size_t slash = u.find('/'); std::string host = u.substr(0, slash), path = u.substr(slash);
  int fd = socket(AF_INET, SOCK_STREAM, 0); sockaddr_in a{}; a.sin_family = AF_INET; a.sin_port = htons(atoi(host.substr(host.find(':') + 1).c_str())); inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  timeval tv{timeout / 1000, 0}; setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  if (connect(fd, (sockaddr *)&a, sizeof a) != 0) { close(fd); g_error = 5201; return -1; }
  std::string req = "POST " + path + " HTTP/1.0\r\nHost: " + host + "\r\n" + headers.s + "Content-Length: " + std::to_string(data.v.size()) + "\r\n\r\n" + std::string(data.v.begin(), data.v.end());
  for (size_t sent = 0; sent < req.size();) { ssize_t n = send(fd, req.data() + sent, req.size() - sent, MSG_NOSIGNAL); if (n <= 0) break; sent += n; }
  std::string res; char buf[65536]; ssize_t n; while ((n = recv(fd, buf, sizeof buf, 0)) > 0) res.append(buf, n); close(fd);
  size_t body = res.find("\r\n\r\n"); if (body == std::string::npos) { g_error = 5203; return -1; }
  result.v.assign(res.begin() + body + 4, res.end()); return atoi(res.c_str() + 9);
}

// Market data
enum ENUM_TIMEFRAMES { PERIOD_M1 = 1, PERIOD_M2 = 2, PERIOD_M3 = 3, PERIOD_M4 = 4, PERIOD_M5 = 5, PERIOD_M6 = 6, PERIOD_M10 = 10, PERIOD_M12 = 12, PERIOD_M15 = 15, PERIOD_M20 = 20, PERIOD_M30 = 30, PERIOD_H1 = 60, PERIOD_H2 = 120, PERIOD_H3 = 180, PERIOD_H4 = 240, PERIOD_H6 = 360, PERIOD_H8 = 480, PERIOD_H12 = 720, PERIOD_D1 = 1440, PERIOD_W1 = 10080, PERIOD_MN1 = 43200 };
inline string EnumToString(ENUM_TIMEFRAMES tf) { int m = tf; std::string s = m >= 43200 ? "MN1" : m >= 10080 ? "W1" : m >= 1440 ? "D1" : m >= 60 ? "H" + std::to_string(m / 60) : "M" + std::to_string(m); return "PERIOD_" + s; }
struct MqlRates { datetime time; double open, high, low, close; long tick_volume; int spread; long real_volume; };
struct MqlTick { datetime time; double bid, ask, last; ulong volume; long time_msc; uint flags; double volume_real; };
enum { SERIES_SYNCHRONIZED = 1, SERIES_FIRSTDATE, SERIES_TERMINAL_FIRSTDATE }; enum { SYMBOL_CALC_MODE_FOREX = 0, SYMBOL_CALC_MODE_FOREX_NO_LEVERAGE = 5, SYMBOL_TRADE_MODE_FULL = 4 };
enum SI { SYMBOL_DIGITS = 1, SYMBOL_CUSTOM, SYMBOL_TRADE_CALC_MODE, SYMBOL_TRADE_MODE, SYMBOL_FILLING_MODE, SYMBOL_TRADE_STOPS_LEVEL };
enum SS { SYMBOL_CURRENCY_BASE = 1, SYMBOL_CURRENCY_PROFIT, SYMBOL_DESCRIPTION, SYMBOL_PATH };
enum SD { SYMBOL_POINT = 1, SYMBOL_VOLUME_MIN, SYMBOL_VOLUME_MAX, SYMBOL_VOLUME_STEP, SYMBOL_TRADE_CONTRACT_SIZE };
struct Sym { std::string base, profit; int digits; std::string about; int calc = 0, trade = 4; bool custom = false; double bid = 0, ask = 0, contract = 100000, step = 0.01; bool selected = false; };
inline std::map<std::string, Sym> g_symbols;
inline std::vector<std::string> g_order;
inline long g_now = 0;
inline datetime TimeTradeServer() { return g_now; }
inline datetime TimeCurrent() { return g_now; }

struct Bar { long t; double o, h, l, c; long v; };
// What this terminal has of a symbol: how many bars, and how long ago they end. Empty map: everything, 1,200 synthetic bars.
struct Stored { long behind; int bars; };
inline std::map<std::string, Stored> g_stored;
inline std::vector<Bar> bars_of(const string &symbol, ENUM_TIMEFRAMES tf) {
  Stored have{0, 1200}; if (!g_stored.empty()) { auto i = g_stored.find(symbol.s); have = i == g_stored.end() ? Stored{0, 0} : i->second; }
  std::vector<Bar> out; long step = (long)tf * 60, now = g_now - have.behind, last = now / step * step; const Sym &s = g_symbols[symbol.s];
  auto price = [&](long t) { return s.bid * (1 + 0.001 * std::sin(t / 7200.0)); };
  for (int i = have.bars - 1; i >= 0; i--) { long t = last - i * step; double o = price(t), c = price(std::min(t + step, now)); out.push_back({t, o, std::max(o, c) * 1.0001, std::min(o, c) * 0.9999, c, 100 + i % 7}); }
  return out;
}
inline bool signed_in();
inline void await_broker(bool missing) { if (missing && !signed_in()) std::this_thread::sleep_for(std::chrono::seconds(4)); } // 45 s in MT5
inline int PeriodSeconds(ENUM_TIMEFRAMES tf) { return (int)tf * 60; }
inline std::set<std::string> g_loaded; // MT5 knows nothing about a chart until its candles were asked for once
inline int fill(const std::vector<Bar> &b, Array<MqlRates> &r) { r.v.clear(); for (auto &x : b) r.v.push_back({datetime(x.t), x.o, x.h, x.l, x.c, x.v, 10, 0}); return (int)b.size(); }
inline int CopyRates(const string &s, ENUM_TIMEFRAMES tf, int start, int count, Array<MqlRates> &r) { auto b = bars_of(s, tf); g_loaded.insert(s.s + EnumToString(tf).s); await_broker((int)b.size() < start + count); if ((int)b.size() <= start) { g_error = 4401; return -1; } b.resize(b.size() - start); if ((int)b.size() > count) b.erase(b.begin(), b.end() - count); return fill(b, r); }
inline int CopyRates(const string &s, ENUM_TIMEFRAMES tf, datetime from, int count, Array<MqlRates> &r) { std::vector<Bar> b, all = bars_of(s, tf); for (auto &x : all) if (x.t <= from.v) b.push_back(x); await_broker((int)b.size() < count || from.v > all.back().t); if ((int)b.size() > count) b.erase(b.begin(), b.end() - count); if (b.empty()) { g_error = 4401; return -1; } return fill(b, r); }
inline int Bars(const string &s, ENUM_TIMEFRAMES tf) { return g_loaded.count(s.s + EnumToString(tf).s) ? (int)bars_of(s, tf).size() : 0; }
inline int Bars(const string &s, ENUM_TIMEFRAMES tf, datetime from, datetime to) { int n = 0; for (auto &x : bars_of(s, tf)) n += x.t >= from.v && x.t <= to.v; return n; }
inline long SeriesInfoInteger(const string &s, ENUM_TIMEFRAMES tf, int p) { if (!g_loaded.count(s.s + EnumToString(tf).s)) return 0; if (p == SERIES_SYNCHRONIZED) return 1; auto b = bars_of(s, tf); return b.empty() ? 0 : b.front().t; }
inline bool SymbolSelect(const string &s, bool) { auto i = g_symbols.find(s.s); if (i == g_symbols.end()) { g_error = 4301; return false; } i->second.selected = true; return true; }
inline int SymbolsTotal(bool) { return (int)g_order.size(); }
inline string SymbolName(int i, bool) { return g_order[i]; }
inline long SymbolInfoInteger(const string &n, SI p) {
  const Sym &s = g_symbols[n.s];
  switch (p) { case SYMBOL_DIGITS: return s.digits; case SYMBOL_CUSTOM: return s.custom; case SYMBOL_TRADE_CALC_MODE: return s.calc; case SYMBOL_TRADE_MODE: return s.trade; case SYMBOL_FILLING_MODE: return 2; default: return 0; }
}
inline string SymbolInfoString(const string &n, SS p) { const Sym &s = g_symbols[n.s]; return p == SYMBOL_CURRENCY_BASE ? s.base : p == SYMBOL_CURRENCY_PROFIT ? s.profit : p == SYMBOL_DESCRIPTION ? s.about : "Path\\" + n.s; }
enum { SYMBOL_BID = 100, SYMBOL_ASK = 101 };
inline double SymbolInfoDouble(const string &n, int p) {
  const Sym &s = g_symbols[n.s];
  switch (p) { case SYMBOL_POINT: return std::pow(10, -s.digits); case SYMBOL_VOLUME_MIN: case SYMBOL_VOLUME_STEP: return s.step; case SYMBOL_VOLUME_MAX: return 100; case SYMBOL_TRADE_CONTRACT_SIZE: return s.contract; case SYMBOL_BID: return s.bid; case SYMBOL_ASK: return s.ask; default: return 0; }
}
inline bool SymbolInfoTick(const string &n, MqlTick &t) { const Sym &s = g_symbols[n.s]; if (!s.selected) return false; t = {datetime(g_now), s.bid, s.ask, 0, 0, g_now * 1000, 0, 0}; return true; }
// One tick each second of the last hour
enum { COPY_TICKS_ALL = 3 };
inline int CopyTicks(const string &n, Array<MqlTick> &out, uint, ulong from, uint count) {
  const Sym &s = g_symbols[n.s]; out.v.clear();
  for (long t = std::max<long>((from + 999) / 1000, g_now - 3600); t <= g_now && out.v.size() < count; t++) { double p = s.bid + (t % 5) * std::pow(10, -s.digits); out.v.push_back({datetime(t), p, p + s.ask - s.bid, 0, 0, t * 1000, 6, 0}); }
  return (int)out.v.size();
}
// Every symbol but gold has two levels of depth
enum { BOOK_TYPE_SELL = 1, BOOK_TYPE_BUY, BOOK_TYPE_SELL_MARKET, BOOK_TYPE_BUY_MARKET };
struct MqlBookInfo { int type; double price; long volume; double volume_real; };
inline std::set<std::string> g_book;
inline bool MarketBookAdd(const string &n) { if (n.s == "XAUUSD") { g_error = 4901; return false; } g_book.insert(n.s); return true; }
inline bool MarketBookRelease(const string &n) { return g_book.erase(n.s) > 0; }
inline bool MarketBookGet(const string &n, Array<MqlBookInfo> &b) { if (!g_book.count(n.s)) return false; const Sym &s = g_symbols[n.s]; double p = std::pow(10, -s.digits); b.v = {{1, s.ask + p, 7, 0}, {1, s.ask, 3, 2.5}, {2, s.bid, 4, 0}, {2, s.bid - p, 9, 0}}; return true; }

// Account and terminal
enum { ACCOUNT_LOGIN = 1, ACCOUNT_MARGIN_MODE, ACCOUNT_TRADE_ALLOWED, ACCOUNT_MARGIN_MODE_RETAIL_HEDGING = 2, ACCOUNT_SERVER = 1, ACCOUNT_COMPANY = 2, ACCOUNT_CURRENCY = 3, ACCOUNT_BALANCE = 1, ACCOUNT_EQUITY = 2 };
enum { TERMINAL_CONNECTED = 1, TERMINAL_TRADE_ALLOWED, TERMINAL_BUILD, MQL_TRADE_ALLOWED = 1 };
struct Account { long login = 0; std::string server, company; double balance = 0, equity = 0; bool online = true, trading = true; };
inline Account g_account;
inline long AccountInfoInteger(int p) { return p == ACCOUNT_LOGIN ? g_account.login : p == ACCOUNT_MARGIN_MODE ? 2 : g_account.trading; }
inline string AccountInfoString(int p) { return p == ACCOUNT_SERVER ? g_account.server : p == ACCOUNT_CURRENCY ? "USD" : g_account.company; }
inline double AccountInfoDouble(int p) { return p == ACCOUNT_BALANCE ? g_account.balance : g_account.equity; }
inline bool signed_in() { return g_account.online; }
inline long TerminalInfoInteger(int p) { return p == TERMINAL_CONNECTED ? g_account.online : p == TERMINAL_TRADE_ALLOWED ? g_account.trading : 5500; }
inline long MQLInfoInteger(int) { return g_account.trading; }
inline long ChartID() { return 1234567 + getpid(); }

// Positions, history and orders
enum { POSITION_TYPE_BUY, POSITION_TYPE_SELL };
enum { DEAL_TYPE_BUY, DEAL_TYPE_SELL };
enum { DEAL_ENTRY_IN, DEAL_ENTRY_OUT, DEAL_ENTRY_INOUT, DEAL_ENTRY_OUT_BY };
enum PI { POSITION_IDENTIFIER, POSITION_TYPE, POSITION_TIME, POSITION_MAGIC };
enum PD { POSITION_VOLUME, POSITION_PRICE_OPEN, POSITION_SL, POSITION_TP };
enum PS { POSITION_SYMBOL };
enum DI { DEAL_ENTRY, DEAL_POSITION_ID, DEAL_MAGIC, DEAL_TIME, DEAL_TYPE };
enum DD { DEAL_VOLUME, DEAL_PRICE, DEAL_COMMISSION, DEAL_FEE, DEAL_SWAP, DEAL_PROFIT, DEAL_SL, DEAL_TP };
enum DS { DEAL_SYMBOL, DEAL_COMMENT };
struct Position { long id; std::string symbol; int type; double volume, price, sl, tp; long time, magic; };
struct Deal { long position; int entry; double volume; long magic; };
inline std::vector<Position> g_positions; inline std::vector<Deal> g_deals, g_view; inline Position *g_sel = nullptr;
inline int PositionsTotal() { return (int)g_positions.size(); }
inline ulong PositionGetTicket(int i) { if (i < 0 || i >= PositionsTotal()) return 0; g_sel = &g_positions[i]; return g_sel->id; }
inline long PositionGetInteger(PI p) { return p == POSITION_IDENTIFIER ? g_sel->id : p == POSITION_TYPE ? g_sel->type : p == POSITION_TIME ? g_sel->time : g_sel->magic; }
inline double PositionGetDouble(PD p) { return p == POSITION_VOLUME ? g_sel->volume : p == POSITION_PRICE_OPEN ? g_sel->price : p == POSITION_SL ? g_sel->sl : g_sel->tp; }
inline string PositionGetString(PS) { return g_sel->symbol; }
inline bool HistorySelect(datetime, datetime) { g_view = g_deals; return true; }
inline bool HistorySelectByPosition(long id) { g_view.clear(); for (auto &d : g_deals) if (d.position == id) g_view.push_back(d); return true; }
inline int HistoryDealsTotal() { return (int)g_view.size(); }
inline ulong HistoryDealGetTicket(int i) { return i + 1; }
inline long HistoryDealGetInteger(ulong t, DI p) { auto &d = g_view[t - 1]; return p == DEAL_ENTRY ? d.entry : p == DEAL_POSITION_ID ? d.position : p == DEAL_TIME ? g_now : p == DEAL_TYPE ? d.entry : d.magic; }
inline double HistoryDealGetDouble(ulong t, DD p) { return p == DEAL_VOLUME ? g_view[t - 1].volume : p == DEAL_PRICE ? 1.0844 : p == DEAL_COMMISSION ? -2 : p == DEAL_FEE ? -0.5 : p == DEAL_PROFIT ? 12 : 0; }
inline string HistoryDealGetString(ulong, DS p) { return p == DEAL_SYMBOL ? "EURUSD" : "a\tnote"; }

enum ENUM_ORDER_TYPE_FILLING { ORDER_FILLING_FOK, ORDER_FILLING_IOC, ORDER_FILLING_RETURN };
enum { SYMBOL_FILLING_FOK = 1, SYMBOL_FILLING_IOC = 2 };
enum { TRADE_ACTION_DEAL = 1, TRADE_ACTION_SLTP = 6, ORDER_TYPE_BUY = 0, ORDER_TYPE_SELL = 1 };
enum { TRADE_RETCODE_REQUOTE = 10004, TRADE_RETCODE_REJECT = 10006, TRADE_RETCODE_PLACED = 10008, TRADE_RETCODE_DONE, TRADE_RETCODE_DONE_PARTIAL, TRADE_RETCODE_PRICE_CHANGED = 10020, TRADE_RETCODE_PRICE_OFF };
struct MqlTradeRequest { int action; ulong magic, order; string symbol; double volume, price, stoplimit, sl, tp; ulong deviation; int type; ENUM_ORDER_TYPE_FILLING type_filling; int type_time; datetime expiration; string comment; ulong position; };
struct MqlTradeResult { uint retcode; ulong deal, order; double volume, price; };
inline long g_next_id = 900001; inline std::vector<int> g_reject; inline int g_orders = 0;
inline void close_volume(size_t i, double volume, long magic) {
  Position &p = g_positions[i]; g_deals.push_back({p.id, DEAL_ENTRY_OUT, volume, magic});
  p.volume -= volume; if (p.volume < 1e-9) g_positions.erase(g_positions.begin() + i);
}
inline bool OrderSend(const MqlTradeRequest &r, MqlTradeResult &out) {
  g_orders++;
  if (!g_reject.empty()) { out.retcode = g_reject.front(); g_reject.erase(g_reject.begin()); return false; }
  out.retcode = TRADE_RETCODE_DONE;
  for (size_t i = 0; i < g_positions.size(); i++) if (r.position && g_positions[i].id == (long)r.position) {
    if (r.action == TRADE_ACTION_SLTP) { g_positions[i].sl = r.sl; g_positions[i].tp = r.tp; }
    else close_volume(i, r.volume, r.magic);
    return true;
  }
  if (r.position) { out.retcode = TRADE_RETCODE_REJECT; return false; }
  Position p{g_next_id++, r.symbol.s, r.type, r.volume, r.price, r.sl, r.tp, g_now, (long)r.magic};
  g_positions.push_back(p); g_deals.push_back({p.id, DEAL_ENTRY_IN, p.volume, p.magic}); return true;
}
// Inputs come from the environment, the way MetaTrader's input dialog would set them.
inline string setting(const char *n, const string &d) { const char *v = getenv(n); return v ? string(v) : d; }
inline double setting(const char *n, double d) { const char *v = getenv(n); return v ? atof(v) : d; }
inline long setting(const char *n, long d) { const char *v = getenv(n); return v ? atoll(v) : d; }
inline int setting(const char *n, int d) { const char *v = getenv(n); return v ? atoi(v) : d; }
inline bool setting(const char *n, bool d) { const char *v = getenv(n); return v ? atoi(v) != 0 : d; }
