//+------------------------------------------------------------------+
//| PulseCopier.mq5                                                  |
//| Attach it to one chart in the terminal of every account. It      |
//| reports the account to Pulse Charts, where you choose which one  |
//| leads and which ones copy it.                                    |
//|                                                                  |
//| THIS EA PLACES TRADES on an account that you switch to "Live" in |
//| Pulse Charts, and only while Algo Trading is on in its terminal. |
//| On every other account it only reads.                            |
//+------------------------------------------------------------------+
#property copyright "Pulse Charts"
#property version   "2.00"
#property description "Reports this account to Pulse Charts and copies trades between your accounts when you switch that on there."

#define EA_VERSION      "2.00"
#define FOLDER          "PulseCharts\\"
#define TIMER_MS        25
#define HEARTBEAT_MS    500
#define HISTORY_MS      5000
#define RETRY_MS        1000
#define STALE_MS        3000
#define BACKOFF_MS      3000
#define FILE_TIMEOUT_MS 3000
#define PICKUP_MS       700   // a running Pulse Charts takes a request away sooner than this
#define OLD_AGE_MS      86400000
// The Lead position number is stored inside the magic number, so a copy can always be matched
// to its original, also after a restart.
#define MAGIC_BASE      8424000000000000000

// What Pulse Charts wants from this account. It comes with every answer.
string g_role = "none";      // none, lead or follow
bool   g_live = false;       // place real orders; otherwise only log what would be done
string g_sizing = "balance"; // balance, equity or lead
double g_multiplier = 1;
double g_max_lots = 0;
double g_max_gap = 0;        // percent of the Lead's price
long   g_max_age = 0;        // seconds
string g_pause = "";         // a reason not to open new copies
long   g_lead_login = 0;
string g_symbol_map = "";

struct LeadPosition
  {
   long   id;
   string symbol;
   string pair;     // currencies of a forex symbol, such as EURUSD, otherwise empty
   bool   buy;
   double volume;
   double initial;
   double price;
   double sl;
   double tp;
   double contract;
   long   age;
  };

LeadPosition g_lead[];
long   g_closed[];
double g_lead_balance = 0;
double g_lead_equity  = 0;
long   g_handled[];      // Lead positions already copied, skipped or reported
long   g_backoff_id[];   // copies whose last change failed
ulong  g_backoff_at[];
long   g_known[];        // own positions already seen by this EA
ulong  g_seen_at[];      // and when it first saw them
bool   g_first = true;   // the first pass marks existing positions as old
string g_closed_rows = ""; // C lines: positions closed in the last days
double g_day_result = 0;   // closed today, on the broker's clock
ulong  g_history_at = 0;
int    g_last_total = -1;
string g_last_rows = "";
ulong  g_sent_at = 0;
ulong  g_retry_at = 0;
ulong  g_count;          // numbers the files, so that an old answer is never taken for a new one
string g_session;
string g_note = "";

int OnInit()
  {
   g_session = "C" + IntegerToString(ChartID());
   g_count   = GetTickCount64();
   FolderCreate("PulseCharts");
   if(!EventSetMillisecondTimer(TIMER_MS))
      return(INIT_FAILED);
   Note("looking for Pulse Charts");
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

// A trade goes out at once instead of waiting for the next timer event.
void OnTrade()
  {
   OnTimer();
  }

void OnTimer()
  {
   ulong now = GetTickCount64();
   if(now < g_retry_at)
      return;
   if(AccountInfoInteger(ACCOUNT_LOGIN) <= 0)
     {
      Note("sign in first: File > Login to Trade Account");
      return;
     }
   // While offline the position list can be incomplete, so it is left out.
   bool connected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   string rows = connected && IsHedging() ? PositionRows(now) : "";
   // A follower asks all the time: Pulse Charts keeps its question until the Lead trades.
   if(g_role != "follow" && rows == g_last_rows && now - g_sent_at < HEARTBEAT_MS)
      return;
   string lines[];
   if(!Exchange(Header(connected) + rows + (connected ? g_closed_rows : ""), lines))
     {
      g_retry_at = GetTickCount64() + RETRY_MS;
      return;
     }
   g_last_rows = rows;
   g_sent_at   = now;
   if(g_role != "follow")
     {
      Note(g_role == "lead" ? "this account leads" : "connected, not copying");
      return;
     }
   string problem = ReadLead(lines);
   if(problem == "")
      problem = Refuse();
   if(problem != "")
     {
      Note(problem);
      return;
     }
   ManageCopies();
   if(g_pause == "")
      CopyNewTrades();
   Note(g_pause != "" ? "no new copies: " + g_pause
        : (g_live ? "LIVE, copying from " : "test, watching ") + IntegerToString(g_lead_login));
  }

// ACCOUNT protocol session login server company connected balance equity currency terminal/program/account may trade
//         hedging broker_time closed_today ea_version copies note
string Header(const bool connected)
  {
   return("ACCOUNT\t2\t" + g_session + "\t" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
          + "\t" + Clean(AccountInfoString(ACCOUNT_SERVER)) + "\t" + Clean(AccountInfoString(ACCOUNT_COMPANY))
          + "\t" + (connected ? "1" : "0")
          + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2)
          + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2)
          + "\t" + Clean(AccountInfoString(ACCOUNT_CURRENCY))
          + "\t" + (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ? "1" : "0") + (MQLInfoInteger(MQL_TRADE_ALLOWED) ? "1" : "0")
          + (AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ? "1" : "0")
          + "\t" + (IsHedging() ? "1" : "0")
          + "\t" + IntegerToString((long)TimeTradeServer())
          + "\t" + DoubleToString(g_day_result, 2)
          + "\t" + EA_VERSION + "\t" + IntegerToString(CountCopies()) + "\t" + Clean(g_note) + "\n");
  }

bool IsHedging()
  {
   return(AccountInfoInteger(ACCOUNT_MARGIN_MODE) == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING);
  }

//+------------------------------------------------------------------+
//| One round trip. The first line of the answer says what to do:    |
//| OK role live sizing multiplier max_lots max_gap max_age          |
//|    lead_login pause symbol_map                                   |
//+------------------------------------------------------------------+
bool Exchange(const string body, string &lines[])
  {
   char data[];
   char result[];
   int size = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8) - 1; // without the final zero
   ArrayResize(data, size);
   if(!SendFile(data, result))
      return(false);
   string f[];
   int total = StringSplit(CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8), '\n', lines);
   int n = total < 1 ? 0 : StringSplit(lines[0], '\t', f);
   if(n < 1 || f[0] != "OK")
     {
      Note(n > 0 && f[0] == "WAIT" ? "another chart or terminal already reports this account" : n > 0 ? lines[0] : "empty answer");
      return(false);
     }
   string role = n >= 11 && f[1] == "follow" ? "follow" : n >= 2 && f[1] == "lead" ? "lead" : "none";
   g_live = role == "follow" && f[2] == "1";
   if(role == "follow")
     {
      long lead = StringToInteger(f[8]);
      if(lead != g_lead_login)
         ArrayResize(g_handled, 0);
      g_sizing     = f[3];
      g_multiplier = StringToDouble(f[4]);
      g_max_lots   = StringToDouble(f[5]);
      g_max_gap    = StringToDouble(f[6]);
      g_max_age    = StringToInteger(f[7]);
      g_lead_login = lead;
      g_pause      = f[9];
      g_symbol_map = f[10];
     }
   g_role = role;
   return(true);
  }

// Writes NAME.ask and waits for NAME.reply. Renaming makes each file appear complete.
bool SendFile(char &data[], char &result[])
  {
   g_count++;
   string name = FOLDER + g_session + "-" + IntegerToString((long)g_count);
   ResetLastError();
   int file = FileOpen(name + ".tmp", FILE_WRITE | FILE_BIN);
   if(file == INVALID_HANDLE)
     {
      Note("cannot write to MQL5/Files, error " + IntegerToString(GetLastError()));
      return(false);
     }
   FileWriteArray(file, data);
   FileClose(file);
   if(!FileMove(name + ".tmp", 0, name + ".ask", FILE_REWRITE))
     {
      Note("cannot write to MQL5/Files, error " + IntegerToString(GetLastError()));
      FileDelete(name + ".tmp");
      return(false);
     }

   ulong started = GetTickCount64();
   while(!FileIsExist(name + ".reply"))
     {
      ulong waited = GetTickCount64() - started;
      if(IsStopped() || waited > FILE_TIMEOUT_MS || (waited > PICKUP_MS && FileIsExist(name + ".ask")))
        {
         FileDelete(name + ".ask");
         Note("waiting for Pulse Charts. Open the app.");
         return(false);
        }
      Sleep(waited < 50 ? 1 : 5);
     }
   file = FileOpen(name + ".reply", FILE_READ | FILE_BIN);
   if(file == INVALID_HANDLE)
      return(false);
   FileReadArray(file, result);
   FileClose(file);
   FileDelete(name + ".reply");
   return(true);
  }

//+------------------------------------------------------------------+
//| The Lead's positions follow in the answer: NONE, or              |
//| LEAD age_ms balance equity, then its P and C lines.              |
//| Returns "" when they are usable.                                 |
//+------------------------------------------------------------------+
string ReadLead(string &lines[])
  {
   string f[];
   int total = ArraySize(lines);
   if(total < 2 || StringSplit(lines[1], '\t', f) < 4 || f[0] != "LEAD")
      return("waiting for the leading account " + IntegerToString(g_lead_login) + ". Open its MT5.");
   if(StringToInteger(f[1]) > STALE_MS)
      return("the leading account stopped reporting. Open copies keep their stop loss and take profit.");
   g_lead_balance = StringToDouble(f[2]);
   g_lead_equity  = StringToDouble(f[3]);

   ArrayResize(g_lead, 0);
   ArrayResize(g_closed, 0);
   for(int i = 2; i < total; i++)
     {
      int n = StringSplit(lines[i], '\t', f);
      if(n == 2 && f[0] == "C")
         Append(g_closed, StringToInteger(f[1]));
      else if(n == 12 && f[0] == "P")
        {
         int k = ArraySize(g_lead);
         ArrayResize(g_lead, k + 1);
         g_lead[k].id       = StringToInteger(f[1]);
         g_lead[k].symbol   = f[2];
         g_lead[k].buy      = f[3] == "BUY";
         g_lead[k].volume   = StringToDouble(f[4]);
         g_lead[k].initial  = StringToDouble(f[5]);
         g_lead[k].price    = StringToDouble(f[6]);
         g_lead[k].sl       = StringToDouble(f[7]);
         g_lead[k].tp       = StringToDouble(f[8]);
         g_lead[k].contract = StringToDouble(f[9]);
         g_lead[k].pair     = f[10];
         g_lead[k].age      = StringToInteger(f[11]);
        }
     }
   return("");
  }

//+------------------------------------------------------------------+
//| Reasons not to act on this account at all                        |
//+------------------------------------------------------------------+
string Refuse()
  {
   if(AccountInfoInteger(ACCOUNT_LOGIN) == g_lead_login)
      return("this is the leading account itself");
   if(!IsHedging())
      return("this account is not a hedging account, so separate copies cannot be tracked");
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      return("no broker connection");
   if(g_live && !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED))
      return("Algo Trading is off. Press the Algo Trading button in this MT5.");
   if(g_live && !MQLInfoInteger(MQL_TRADE_ALLOWED))
      return("this EA may not trade. Press F7 on its chart and tick Allow Algo Trading.");
   if(g_live && !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED))
      return("this account may not trade. Sign in with the main password, not the investor one.");
   return("");
  }

//+------------------------------------------------------------------+
//| Follow closes, partial closes, stop loss and take profit         |
//+------------------------------------------------------------------+
void ManageCopies()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      long  id     = ticket == 0 ? 0 : LeadId(PositionGetInteger(POSITION_MAGIC));
      if(id == 0 || !g_live || InBackoff(id))
         continue;
      int k = FindLead(id);
      if(k < 0)
        {
         // Missing is not the same as closed: only the Lead's own trade history confirms a close.
         if(Contains(g_closed, id))
            Reduce(ticket, id, PositionGetDouble(POSITION_VOLUME), "Lead closed");
         else if(!Contains(g_handled, -id))
           {
            Append(g_handled, -id);
            Print("Pulse Copier: Lead position ", id, " is neither open nor in its recent history. Its copy is left alone.");
           }
         continue;
        }
      string symbol = PositionGetString(POSITION_SYMBOL);
      double volume = PositionGetDouble(POSITION_VOLUME);
      double step   = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
      double share  = g_lead[k].initial > 0 ? g_lead[k].volume / g_lead[k].initial : 1;
      if(share < 0.9999)
        {
         double target = RoundDown(InitialVolume(PositionGetInteger(POSITION_IDENTIFIER), volume) * share, step);
         if(target >= SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN) && volume - target >= step * 0.99)
           {
            Reduce(ticket, id, volume - target, "Lead closed a part");
            continue;
           }
        }
      int    digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      double point  = SymbolInfoDouble(symbol, SYMBOL_POINT);
      double sl     = NormalizeDouble(g_lead[k].sl, digits);
      double tp     = NormalizeDouble(g_lead[k].tp, digits);
      if(MathAbs(sl - PositionGetDouble(POSITION_SL)) > point / 2 || MathAbs(tp - PositionGetDouble(POSITION_TP)) > point / 2)
        {
         MqlTradeRequest request = {};
         request.action   = TRADE_ACTION_SLTP;
         request.position = ticket;
         request.symbol   = symbol;
         request.sl       = sl;
         request.tp       = tp;
         Execute(request, id, "stop loss and take profit");
        }
     }
  }

void Reduce(const ulong ticket, const long id, const double volume, const string why)
  {
   MqlTradeRequest request = {};
   bool buy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
   string symbol = PositionGetString(POSITION_SYMBOL);
   request.action       = TRADE_ACTION_DEAL;
   request.position     = ticket;
   request.symbol       = symbol;
   request.volume       = NormalizeDouble(volume, 4);
   request.type         = buy ? ORDER_TYPE_SELL : ORDER_TYPE_BUY;
   request.price        = SymbolInfoDouble(symbol, buy ? SYMBOL_BID : SYMBOL_ASK);
   request.deviation    = 1000; // getting out matters more than the exact price
   request.magic        = MAGIC_BASE + id;
   request.type_filling = Filling(symbol);
   Execute(request, id, why);
  }

//+------------------------------------------------------------------+
//| Open copies of trades the Lead has just made                     |
//+------------------------------------------------------------------+
void CopyNewTrades()
  {
   for(int k = 0; k < ArraySize(g_lead); k++)
     {
      long id = g_lead[k].id;
      if(Contains(g_handled, id))
         continue;
      if(HasCopy(id))
        {
         Append(g_handled, id);
         continue;
        }
      string label = (g_lead[k].buy ? "BUY " : "SELL ") + g_lead[k].symbol + ", Lead position " + IntegerToString(id);
      if(g_lead[k].age > g_max_age * 1000)
        {
         Skip(id, label, "it is older than " + IntegerToString(g_max_age) + " s, or its price was out of reach until now");
         continue;
        }
      string symbol = FollowerSymbol(g_lead[k].symbol, g_lead[k].pair);
      if(symbol == "")
        {
         Skip(id, label, "no single matching symbol on this account. Add it to the symbol pairs in Pulse Charts.");
         continue;
        }
      MqlTick tick;
      if(!SymbolInfoTick(symbol, tick) || tick.bid <= 0 || tick.ask <= 0)
         continue; // no quote yet: try again while the trade is fresh
      double price = g_lead[k].buy ? tick.ask : tick.bid;
      double gap   = MathAbs(price - g_lead[k].price);
      if(gap > g_lead[k].price * g_max_gap / 100)
         continue; // may come back within the age limit
      double volume = CopyVolume(k, symbol);
      if(volume <= 0)
        {
         Skip(id, label, "the copy would be smaller than the smallest lot");
         continue;
        }
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      MqlTradeRequest request = {};
      request.action       = TRADE_ACTION_DEAL;
      request.symbol       = symbol;
      request.volume       = volume;
      request.type         = g_lead[k].buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
      request.price        = price;
      request.sl           = NormalizeDouble(g_lead[k].sl, digits);
      request.tp           = NormalizeDouble(g_lead[k].tp, digits);
      request.deviation    = (ulong)MathMax(1, (g_lead[k].price * g_max_gap / 100 - gap) / SymbolInfoDouble(symbol, SYMBOL_POINT));
      request.magic        = MAGIC_BASE + id;
      request.comment      = "Pulse copy " + IntegerToString(id);
      request.type_filling = Filling(symbol);
      if(!g_live)
        {
         Append(g_handled, id);
         Print("Pulse Copier: TEST, would open ", DoubleToString(volume, 2), " lots, ", label);
         continue;
        }
      // Marked before sending. Only an answer that rules out execution makes it eligible again.
      Append(g_handled, id);
      uint code = Execute(request, id, "open " + DoubleToString(volume, 2) + " lots, " + label);
      if(code == TRADE_RETCODE_REQUOTE || code == TRADE_RETCODE_PRICE_CHANGED || code == TRADE_RETCODE_PRICE_OFF)
         ArrayResize(g_handled, ArraySize(g_handled) - 1);
     }
  }

double CopyVolume(const int k, const string symbol)
  {
   double ratio = g_multiplier;
   if(g_sizing == "balance")
      ratio *= g_lead_balance > 0 ? AccountInfoDouble(ACCOUNT_BALANCE) / g_lead_balance : 0;
   if(g_sizing == "equity")
      ratio *= g_lead_equity > 0 ? AccountInfoDouble(ACCOUNT_EQUITY) / g_lead_equity : 0;
   // One lot can mean a different amount on another server.
   double contract = SymbolInfoDouble(symbol, SYMBOL_TRADE_CONTRACT_SIZE);
   if(contract > 0 && g_lead[k].contract > 0)
      ratio *= g_lead[k].contract / contract;
   double limit  = MathMin(g_max_lots, SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX));
   double volume = RoundDown(MathMin(g_lead[k].volume * ratio, limit), SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP));
   return(volume < SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN) ? 0 : volume);
  }

double RoundDown(const double volume, const double step)
  {
   return(step > 0 ? NormalizeDouble(MathFloor(volume / step + 0.0000001) * step, 4) : volume);
  }

// The configured name, then the same name, then the only forex symbol with the same two currencies
// (EURUSD here, EURUSD.a there). Anything less certain has to be configured.
string FollowerSymbol(const string lead, const string pair)
  {
   string pairs[];
   int n = StringSplit(g_symbol_map, ';', pairs);
   for(int i = 0; i < n; i++)
     {
      string side[];
      if(StringSplit(pairs[i], '=', side) != 2)
         continue;
      StringTrimLeft(side[0]);
      StringTrimRight(side[0]);
      StringTrimLeft(side[1]);
      StringTrimRight(side[1]);
      if(side[0] == lead)
         return(SymbolSelect(side[1], true) ? side[1] : "");
     }
   if(SymbolSelect(lead, true))
      return(lead);
   string found = "";
   if(pair != "")
      for(int i = 0; i < SymbolsTotal(false); i++)
        {
         string name = SymbolName(i, false);
         if(ForexPair(name) != pair || SymbolInfoInteger(name, SYMBOL_CUSTOM) || SymbolInfoInteger(name, SYMBOL_TRADE_MODE) != SYMBOL_TRADE_MODE_FULL)
            continue;
         if(found != "")
            return(""); // more than one contract fits
         found = name;
        }
   return(found != "" && SymbolSelect(found, true) ? found : "");
  }

string ForexPair(const string symbol)
  {
   long mode = SymbolInfoInteger(symbol, SYMBOL_TRADE_CALC_MODE);
   if(mode != SYMBOL_CALC_MODE_FOREX && mode != SYMBOL_CALC_MODE_FOREX_NO_LEVERAGE)
      return("");
   return(SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE) + SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT));
  }

ENUM_ORDER_TYPE_FILLING Filling(const string symbol)
  {
   long modes = SymbolInfoInteger(symbol, SYMBOL_FILLING_MODE);
   if((modes & SYMBOL_FILLING_FOK) != 0)
      return(ORDER_FILLING_FOK);
   if((modes & SYMBOL_FILLING_IOC) != 0)
      return(ORDER_FILLING_IOC);
   return(ORDER_FILLING_RETURN);
  }

uint Execute(MqlTradeRequest &request, const long id, const string what)
  {
   MqlTradeResult result = {};
   bool sent = OrderSend(request, result);
   bool done = sent && (result.retcode == TRADE_RETCODE_DONE || result.retcode == TRADE_RETCODE_DONE_PARTIAL || result.retcode == TRADE_RETCODE_PLACED);
   Print("Pulse Copier: ", done ? "done: " : "FAILED: ", what, done ? "" : " (code " + IntegerToString((long)result.retcode) + ")");
   if(!done)
     {
      int n = ArraySize(g_backoff_id);
      ArrayResize(g_backoff_id, n + 1);
      ArrayResize(g_backoff_at, n + 1);
      g_backoff_id[n] = id;
      g_backoff_at[n] = GetTickCount64() + BACKOFF_MS;
     }
   return(result.retcode);
  }

//+------------------------------------------------------------------+
//| This account's own positions, for the accounts that copy it       |
//+------------------------------------------------------------------+
// P id symbol side volume initial_volume open_price sl tp contract_size forex_pair age_ms
string PositionRows(const ulong now)
  {
   int total = PositionsTotal();
   if(total != g_last_total || now - g_history_at > HISTORY_MS)
     {
      g_closed_rows = ReadHistory();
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
string ReadHistory()
  {
   datetime now = TimeTradeServer(), today = (datetime)((long)now / 86400 * 86400);
   if(!HistorySelect((datetime)((long)now - 7 * 86400), (datetime)((long)now + 86400)))
      return("");
   long ids[];
   double result = 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      long  type = HistoryDealGetInteger(deal, DEAL_TYPE);
      if(HistoryDealGetInteger(deal, DEAL_TIME) >= (long)today && (type == DEAL_TYPE_BUY || type == DEAL_TYPE_SELL))
         result += HistoryDealGetDouble(deal, DEAL_PROFIT) + HistoryDealGetDouble(deal, DEAL_SWAP)
                   + HistoryDealGetDouble(deal, DEAL_COMMISSION) + HistoryDealGetDouble(deal, DEAL_FEE);
      long entry = HistoryDealGetInteger(deal, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY)
         continue;
      int n = ArraySize(ids);
      ArrayResize(ids, n + 1);
      ids[n] = HistoryDealGetInteger(deal, DEAL_POSITION_ID);
     }
   g_day_result = result;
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

//+------------------------------------------------------------------+
//| Helpers                                                          |
//+------------------------------------------------------------------+
long LeadId(const long magic)
  {
   return(magic > MAGIC_BASE && magic - MAGIC_BASE < 100000000000000 ? magic - MAGIC_BASE : 0);
  }

int CountCopies()
  {
   int count = 0;
   for(int i = 0; i < PositionsTotal(); i++)
      if(PositionGetTicket(i) > 0 && LeadId(PositionGetInteger(POSITION_MAGIC)) > 0)
         count++;
   return(count);
  }

// Open now, or already opened and closed here, for example by its own stop loss.
bool HasCopy(const long id)
  {
   for(int i = 0; i < PositionsTotal(); i++)
      if(PositionGetTicket(i) > 0 && LeadId(PositionGetInteger(POSITION_MAGIC)) == id)
         return(true);
   datetime now = TimeTradeServer();
   if(HistorySelect((datetime)((long)now - 7 * 86400), (datetime)((long)now + 86400)))
      for(int i = 0; i < HistoryDealsTotal(); i++)
         if(LeadId(HistoryDealGetInteger(HistoryDealGetTicket(i), DEAL_MAGIC)) == id)
            return(true);
   return(false);
  }

int FindLead(const long id)
  {
   for(int k = 0; k < ArraySize(g_lead); k++)
      if(g_lead[k].id == id)
         return(k);
   return(-1);
  }

bool InBackoff(const long id)
  {
   for(int i = ArraySize(g_backoff_id) - 1; i >= 0; i--)
      if(g_backoff_id[i] == id)
         return(GetTickCount64() < g_backoff_at[i]);
   return(false);
  }

bool Contains(const long &list[], const long value)
  {
   for(int i = 0; i < ArraySize(list); i++)
      if(list[i] == value)
         return(true);
   return(false);
  }

void Append(long &list[], const long value)
  {
   int n = ArraySize(list);
   ArrayResize(list, n + 1);
   list[n] = value;
  }

void Skip(const long id, const string label, const string why)
  {
   Append(g_handled, id);
   Print("Pulse Copier: skipped ", label, ": ", why);
  }

// Tabs and line breaks separate fields, so they cannot appear inside one.
string Clean(const string text)
  {
   string s = text;
   StringReplace(s, "\t", " ");
   StringReplace(s, "\n", " ");
   return(s);
  }

void Note(const string message)
  {
   if(message == g_note)
      return;
   g_note = message;
   Print("Pulse Copier: ", message);
   Comment("Pulse Copier: ", message);
  }
//+------------------------------------------------------------------+
