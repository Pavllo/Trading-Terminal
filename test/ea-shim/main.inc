// Appended to each Expert Advisor: a scripted terminal. Commands arrive on stdin, `state` prints JSON.
#include <iostream>
#include <poll.h>
#include <sstream>
static void addSymbol(const char *n, const char *b, const char *p, int d, double bid, double ask, const char *about, int calc = 0, double contract = 100000, double step = 0.01, bool custom = false) {
  Sym s; s.base = b; s.profit = p; s.digits = d; s.bid = bid; s.ask = ask; s.about = about; s.calc = calc; s.contract = contract; s.step = step; s.custom = custom; g_symbols[n] = s; g_order.push_back(n);
}
int main() {
  std::ios::sync_with_stdio(false);
  setvbuf(stdout, nullptr, _IOLBF, 0);
  auto env = [](const char *n, const char *d) { const char *v = getenv(n); return std::string(v ? v : d); };
  g_account = {atoll(env("LOGIN", "111").c_str()), env("SERVER", "FundingPips2-SIM"), env("COMPANY", "FundingPips Corp (2)"), atof(env("BALANCE", "100000").c_str()), atof(env("BALANCE", "100000").c_str())};
  addSymbol("EURUSD", "EUR", "USD", 5, 1.08430, 1.08440, "Euro\tvs US Dollar"); addSymbol("USDJPY", "USD", "JPY", 3, 157.123, 157.137, "US Dollar vs Yen");
  addSymbol("XAUUSD", "XAU", "USD", 2, 2650.10, 2650.30, "Gold", 2, 100); addSymbol("NDX100", "USD", "USD", 1, 21000, 21001, "Nasdaq 100", 2, 1, 0.1);
  addSymbol("AAPL", "USD", "USD", 2, 200, 201, "Apple Inc", 32); addSymbol("EURUSD_X", "EUR", "USD", 5, 1, 1, "mine", 0, 100000, 0.01, true);
  long offset = atoll(env("OFFSET", "7200").c_str()); g_now = time(nullptr) + offset;
  for (auto &o : g_order) if (env("SUFFIX", "") != "" && o == "EURUSD") { std::string n = o + env("SUFFIX", ""); g_symbols[n] = g_symbols[o]; g_symbols.erase(o); o = n; }
  if (OnInit() != INIT_SUCCEEDED) { printf("{\"init\":false,\"note\":\"%s\"}\n", g_note.s.c_str()); return 0; }
  for (;;) {
    pollfd p{0, POLLIN, 0};
    if (std::cin.rdbuf()->in_avail() > 0 || poll(&p, 1, 10) > 0) {
      std::string line; if (!std::getline(std::cin, line)) return 0;
      std::istringstream in(line); std::string cmd, sym, side; long id; double a, b, c, d; in >> cmd;
      if (cmd == "price") { in >> sym >> a >> b; g_symbols[sym].bid = a; g_symbols[sym].ask = b; }
      else if (cmd == "open") { in >> id >> side >> sym >> a >> b >> c >> d; long ago = 0; in >> ago; g_positions.push_back({id, sym, side == "SELL", a, b, c, d, g_now - ago, 0}); g_deals.push_back({id, DEAL_ENTRY_IN, a, 0}); }
      else if (cmd == "close") { in >> id; a = 0; in >> a; for (size_t i = 0; i < g_positions.size(); i++) if (g_positions[i].id == id) { close_volume(i, a > 0 ? a : g_positions[i].volume, 0); break; } }
      else if (cmd == "own") { long lead; in >> id >> lead >> side >> sym >> a; long magic = 8424000000000000000 + lead; g_positions.push_back({id, sym, side == "SELL", a, 1, 0, 0, g_now, magic}); g_deals.push_back({id, DEAL_ENTRY_IN, a, magic}); }
      else if (cmd == "vanish") { g_positions.clear(); }
      else if (cmd == "stops") { in >> id >> a >> b; for (auto &x : g_positions) if (x.id == id) { x.sl = a; x.tp = b; } }
      else if (cmd == "stored") { int n; in >> sym >> id >> n; g_stored[sym] = {id, n}; }
      else if (cmd == "online") { in >> a; g_account.online = a != 0; }
      else if (cmd == "equity") { in >> a; g_account.equity = a; }
      else if (cmd == "trading") { in >> a; g_account.trading = a != 0; }
      else if (cmd == "reject") { int code; in >> code; g_reject.push_back(code); }
      else if (cmd == "state") {
        std::string s = "{\"note\":\"" + g_note.s + "\",\"orders\":" + std::to_string(g_orders) + ",\"positions\":["; char buf[400]; bool first = true;
        for (auto &x : g_positions) { snprintf(buf, 400, "%s{\"id\":%lld,\"symbol\":\"%s\",\"side\":\"%s\",\"volume\":%.4f,\"sl\":%.5f,\"tp\":%.5f}", first ? "" : ",", (long long)x.id, x.symbol.c_str(), x.type ? "SELL" : "BUY", x.volume, x.sl, x.tp); s += buf; first = false; }
        puts((s + "]}").c_str());
      }
      continue;
    }
    g_now = time(nullptr) + offset;
    OnTimer();
  }
}
