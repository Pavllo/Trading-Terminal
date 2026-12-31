//+------------------------------------------------------------------+
//| PulseLead.mq5                                                    |
//| Reports this account's open positions to the Pulse copier.       |
//|                                                                  |
//| Read-only: it contains no trading calls. It also works when you  |
//| log in with the investor (read-only) password.                   |
//+------------------------------------------------------------------+
#property copyright "Pulse Charts"
#property version   "1.00"
#property description "Read-only. Reports open positions to PulseFollower on this computer."

input string InpAddress = "http://127.0.0.1:8424"; // Pulse Charts address

#define TIMER_MS        100
#define HEARTBEAT_MS    500
#define HISTORY_MS      5000
#define RETRY_MS        1000
#define HTTP_TIMEOUT_MS 3000
#define OLD_AGE_MS      86400000

long   g_known[];       // positions already seen by this EA
ulong  g_seen_at[];     // and when it first saw them
bool   g_first = true;  // the first pass marks existing positions as old
string g_closed = "";   // C lines: positions closed in the last days
ulong  g_history_at = 0;
int    g_last_total = -1;
string g_last_rows = "";
ulong  g_sent_at = 0;
ulong  g_retry_at = 0;
string g_note = "";

int OnInit()
  {
   if(!EventSetMillisecondTimer(TIMER_MS))
      return(INIT_FAILED);
   Note("connecting to " + InpAddress);
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

void OnTimer()
  {
   ulong now = GetTickCount64();
   if(now < g_retry_at)
      return;
   // While offline the position list can be incomplete, so say nothing rather than something wrong.
   bool connected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED) && AccountInfoInteger(ACCOUNT_LOGIN) > 0;
   if(!connected)
     {
      Note("no broker connection");
      return;
     }
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
     {
      Note("this is not a hedging account, so its trades cannot be copied one by one");
      return;
     }
   string rows = PositionRows(now);
   if(rows == g_last_rows && now - g_sent_at < HEARTBEAT_MS)
      return;
   if(Send(rows + g_closed))
     {
      g_last_rows = rows;
      g_sent_at = now;
     }
  }

// P id symbol side volume initial_volume open_price sl tp contract_size forex_pair age_ms
string PositionRows(const ulong now)
  {
   int total = PositionsTotal();
   if(total != g_last_total || now - g_history_at > HISTORY_MS)
     {
      g_closed = ClosedRows();
      g_history_at = now;
      g_last_total = total;
     }
   string rows = "";
   for(int i = 0; i < total; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0)
         continue;
      long     id     = PositionGetInteger(POSITION_IDENTIFIER);
      string   symbol = PositionGetString(POSITION_SYMBOL);
      int      digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      double   volume = PositionGetDouble(POSITION_VOLUME);
      string   side   = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL";
      datetime opened = (datetime)PositionGetInteger(POSITION_TIME);
      double   price  = PositionGetDouble(POSITION_PRICE_OPEN);
      double   sl     = PositionGetDouble(POSITION_SL);
      double   tp     = PositionGetDouble(POSITION_TP);
      // The larger of two clocks. A trade made while this terminal was offline must not look new.
      long age = MathMax(Age(id, now), ((long)TimeTradeServer() - (long)opened - 2) * 1000);
      // Rounded, so an unchanged position does not count as news on every timer event.
      age = age / 1000 * 1000;
      rows += "P\t" + IntegerToString(id) + "\t" + symbol + "\t" + side
              + "\t" + DoubleToString(volume, 4) + "\t" + DoubleToString(InitialVolume(id, volume), 4)
              + "\t" + DoubleToString(price, digits) + "\t" + DoubleToString(sl, digits) + "\t" + DoubleToString(tp, digits)
              + "\t" + DoubleToString(SymbolInfoDouble(symbol, SYMBOL_TRADE_CONTRACT_SIZE), 2)
              + "\t" + ForexPair(symbol) + "\t" + IntegerToString(age) + "\n";
     }
   g_first = false;
   return(rows);
  }

// The follower uses this to find the same pair under another broker's name.
string ForexPair(const string symbol)
  {
   long mode = SymbolInfoInteger(symbol, SYMBOL_TRADE_CALC_MODE);
   if(mode != SYMBOL_CALC_MODE_FOREX && mode != SYMBOL_CALC_MODE_FOREX_NO_LEVERAGE)
      return("");
   return(SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE) + SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT));
  }

long Age(const long id, const ulong now)
  {
   int n = ArraySize(g_known);
   for(int i = 0; i < n; i++)
      if(g_known[i] == id)
         return(g_seen_at[i] == 0 ? OLD_AGE_MS : (long)(now - g_seen_at[i]));
   ArrayResize(g_known, n + 1);
   ArrayResize(g_seen_at, n + 1);
   g_known[n] = id;
   g_seen_at[n] = g_first ? 0 : now;
   return(g_first ? OLD_AGE_MS : 0);
  }

// Volume the position was opened with, so partial closes can be copied in proportion.
double InitialVolume(const long id, const double current)
  {
   if(!HistorySelectByPosition(id))
      return(current);
   double volume = 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(deal, DEAL_ENTRY) == DEAL_ENTRY_IN)
         volume += HistoryDealGetDouble(deal, DEAL_VOLUME);
     }
   return(MathMax(volume, current));
  }

// The follower closes a copy only when its Lead position is listed here, never because it is missing.
string ClosedRows()
  {
   datetime now = TimeTradeServer();
   if(!HistorySelect((datetime)((long)now - 7 * 86400), (datetime)((long)now + 86400)))
      return("");
   long ids[];
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      long entry = HistoryDealGetInteger(deal, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY)
         continue;
      int n = ArraySize(ids);
      ArrayResize(ids, n + 1);
      ids[n] = HistoryDealGetInteger(deal, DEAL_POSITION_ID);
     }
   for(int i = 0; i < PositionsTotal(); i++) // partly closed positions are still open
      if(PositionGetTicket(i) > 0)
         for(int j = 0; j < ArraySize(ids); j++)
            if(ids[j] == PositionGetInteger(POSITION_IDENTIFIER))
               ids[j] = 0;
   string rows = "";
   for(int j = 0; j < ArraySize(ids); j++)
      if(ids[j] != 0)
         rows += "C\t" + IntegerToString(ids[j]) + "\n";
   return(rows);
  }

bool Send(const string rows)
  {
   string body = "LEAD\t1\t" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
                 + "\t" + AccountInfoString(ACCOUNT_SERVER) + "\t" + AccountInfoString(ACCOUNT_COMPANY) + "\t1"
                 + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2)
                 + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "\n" + rows;
   char data[];
   char result[];
   string headers = "";
   int size = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8) - 1;
   ArrayResize(data, size);
   ResetLastError();
   int status = WebRequest("POST", InpAddress + "/copier/lead", "Content-Type: text/plain; charset=utf-8\r\nX-Pulse-Bridge: 1\r\n",
                           HTTP_TIMEOUT_MS, data, result, headers);
   string reply = status == 200 ? CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8) : "";
   if(StringFind(reply, "OK") == 0)
     {
      Note("reporting account " + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + " (read-only)");
      return(true);
     }
   int error = GetLastError();
   g_retry_at = GetTickCount64() + RETRY_MS;
   if(error == 4014)
      Note("BLOCKED. Add " + InpAddress + " in Tools > Options > Expert Advisors > Allow WebRequest");
   else if(StringFind(reply, "WAIT") == 0)
      Note("another Lead account is already active");
   else
      Note(status == 200 ? reply : "waiting for the Pulse Charts service (error " + IntegerToString(error) + ")");
   return(false);
  }

void Note(const string message)
  {
   if(message == g_note)
      return;
   g_note = message;
   Print("Pulse Lead: ", message);
   Comment("Pulse Lead: ", message);
  }
//+------------------------------------------------------------------+
