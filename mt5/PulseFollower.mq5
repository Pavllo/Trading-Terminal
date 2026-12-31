//+------------------------------------------------------------------+
//| PulseFollower.mq5                                                |
//| Copies positions from a Lead account to this account. Any two    |
//| MT5 hedging accounts work, also with different brokers.          |
//|                                                                  |
//| THIS EA PLACES TRADES once InpLive is true. It starts in dry-run |
//| mode, where it only logs what it would do.                       |
//+------------------------------------------------------------------+
#property copyright "Pulse Charts"
#property version   "1.00"
#property description "Copies trades from a Lead account to this one. Starts in dry-run mode."

enum ENUM_SIZING
  {
   SIZE_BALANCE, // In proportion to balance
   SIZE_EQUITY,  // In proportion to equity
   SIZE_LEAD     // Same lots as the Lead
  };

input string      InpAddress        = "http://127.0.0.1:8424"; // Pulse Charts address
input long        InpLeadLogin      = 0;            // Lead account number (required)
input bool        InpLive           = false;        // Place real orders (false = dry run)
input ENUM_SIZING InpSizing         = SIZE_BALANCE; // Lot sizing
input double      InpMultiplier     = 1.0;          // Lot multiplier
input double      InpMaxLots        = 1.0;          // Largest lot size for one copy
input double      InpMaxGapPercent  = 0.05;         // Skip if price moved further than this from the Lead's entry
input int         InpMaxAgeSeconds  = 10;           // Skip Lead trades older than this
input string      InpSymbolMap      = "";           // Symbol pairs, e.g. NDX100=US100.cash;XAUUSD=GOLD

#define TIMER_MS        50
#define HTTP_TIMEOUT_MS 3000
#define RETRY_MS        1000
#define STALE_MS        3000
#define BACKOFF_MS      3000
// The Lead position number is stored inside the magic number, so a copy can always be matched
// to its original, also after a restart.
#define MAGIC_BASE      8424000000000000000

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
ulong  g_retry_at = 0;
bool   g_warned = false;
string g_note = "";

int OnInit()
  {
   if(InpLeadLogin <= 0)
     {
      Note("set the Lead account number (InpLeadLogin) first");
      return(INIT_PARAMETERS_INCORRECT);
     }
   if(InpMultiplier <= 0 || InpMaxLots <= 0 || InpMaxGapPercent <= 0 || InpMaxAgeSeconds < 1)
     {
      Note("multiplier, largest lot, price gap and age must be above zero");
      return(INIT_PARAMETERS_INCORRECT);
     }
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
   if(GetTickCount64() < g_retry_at)
      return;
   string problem = Receive();
   if(problem == "")
      problem = Refuse();
   if(problem != "")
     {
      Note(problem);
      return;
     }
   Note((InpLive ? "LIVE, copying from " : "dry run, watching ") + IntegerToString(InpLeadLogin));
   ManageCopies();
   CopyNewTrades();
  }

//+------------------------------------------------------------------+
//| Gets the Lead's positions. Returns "" when they are usable.      |
//+------------------------------------------------------------------+
string Receive()
  {
   string body = "FOLLOW\t1\t" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\t" + (InpLive ? "1" : "0")
                 + "\t" + IntegerToString(CountCopies()) + "\t" + g_note;
   char data[];
   char result[];
   string headers = "";
   int size = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8) - 1;
   ArrayResize(data, size);
   ResetLastError();
   int status = WebRequest("POST", InpAddress + "/copier/follow", "Content-Type: text/plain; charset=utf-8\r\nX-Pulse-Bridge: 1\r\n",
                           HTTP_TIMEOUT_MS, data, result, headers);
   if(status != 200)
     {
      int error = GetLastError();
      g_retry_at = GetTickCount64() + RETRY_MS;
      if(error == 4014)
         return("BLOCKED. Add " + InpAddress + " in Tools > Options > Expert Advisors > Allow WebRequest");
      return("waiting for the Pulse Charts service (error " + IntegerToString(error) + ")");
     }
   string lines[];
   int total = StringSplit(CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8), '\n', lines);
   string f[];
   if(total < 1 || StringSplit(lines[0], '\t', f) < 1)
      return("empty reply from the service");
   if(f[0] == "NONE")
      return("waiting for PulseLead on the Lead account");
   if(f[0] != "OK" || ArraySize(f) < 2)
      return(lines[0]);
   if(StringToInteger(f[1]) > STALE_MS)
      return("the Lead account stopped reporting. Open copies keep their stop loss and take profit.");
   if(total < 2 || StringSplit(lines[1], '\t', f) < 8 || f[0] != "LEAD")
      return("unreadable reply from the service");
   if(StringToInteger(f[2]) != InpLeadLogin)
      return("the reporting account is " + f[2] + ", not " + IntegerToString(InpLeadLogin));
   if(!g_warned && !IsFundingPips(f[3] + f[4]) && IsFundingPips(AccountInfoString(ACCOUNT_SERVER) + AccountInfoString(ACCOUNT_COMPANY)))
     {
      g_warned = true;
      Alert("Pulse Follower: FundingPips closes accounts that copy trades in from another firm or broker. Your Lead is ", f[3], ".");
     }
   g_lead_balance = StringToDouble(f[6]);
   g_lead_equity  = StringToDouble(f[7]);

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
   if(AccountInfoInteger(ACCOUNT_LOGIN) == InpLeadLogin)
      return("this is the Lead account itself. Attach PulseFollower to the other account.");
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
      return("this account is not a hedging account, so separate copies cannot be tracked");
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      return("no broker connection");
   if(InpLive && (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)))
      return("trading is switched off. Turn on Algo Trading, and use the main password on this account.");
   return("");
  }

bool IsFundingPips(const string name)
  {
   string s = name;
   StringToUpper(s);
   StringReplace(s, " ", "");
   return(StringFind(s, "FUNDINGPIPS") >= 0);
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
      if(id == 0 || !InpLive || InBackoff(id))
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
            Print("Pulse Follower: Lead position ", id, " is neither open nor in its recent history. Its copy is left alone.");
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
      if(g_lead[k].age > InpMaxAgeSeconds * 1000)
        {
         Skip(id, label, "it is older than " + IntegerToString(InpMaxAgeSeconds) + " s, or its price was out of reach until now");
         continue;
        }
      string symbol = FollowerSymbol(g_lead[k].symbol, g_lead[k].pair);
      if(symbol == "")
        {
         Skip(id, label, "no single matching symbol on this account. Add it to InpSymbolMap.");
         continue;
        }
      MqlTick tick;
      if(!SymbolInfoTick(symbol, tick) || tick.bid <= 0 || tick.ask <= 0)
         continue; // no quote yet: try again while the trade is fresh
      double price = g_lead[k].buy ? tick.ask : tick.bid;
      double gap   = MathAbs(price - g_lead[k].price);
      if(gap > g_lead[k].price * InpMaxGapPercent / 100)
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
      request.deviation    = (ulong)MathMax(1, (g_lead[k].price * InpMaxGapPercent / 100 - gap) / SymbolInfoDouble(symbol, SYMBOL_POINT));
      request.magic        = MAGIC_BASE + id;
      request.comment      = "Pulse copy " + IntegerToString(id);
      request.type_filling = Filling(symbol);
      if(!InpLive)
        {
         Append(g_handled, id);
         Print("Pulse Follower: DRY RUN, would open ", DoubleToString(volume, 2), " lots, ", label);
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
   double ratio = InpMultiplier;
   if(InpSizing == SIZE_BALANCE)
      ratio *= g_lead_balance > 0 ? AccountInfoDouble(ACCOUNT_BALANCE) / g_lead_balance : 0;
   if(InpSizing == SIZE_EQUITY)
      ratio *= g_lead_equity > 0 ? AccountInfoDouble(ACCOUNT_EQUITY) / g_lead_equity : 0;
   // One lot can mean a different amount on another server.
   double contract = SymbolInfoDouble(symbol, SYMBOL_TRADE_CONTRACT_SIZE);
   if(contract > 0 && g_lead[k].contract > 0)
      ratio *= g_lead[k].contract / contract;
   double limit  = MathMin(InpMaxLots, SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX));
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
   int n = StringSplit(InpSymbolMap, ';', pairs);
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
   Print("Pulse Follower: ", done ? "done: " : "FAILED: ", what, done ? "" : " (code " + IntegerToString((long)result.retcode) + ")");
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

double InitialVolume(const long position, const double current)
  {
   if(!HistorySelectByPosition(position))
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
   Print("Pulse Follower: skipped ", label, ": ", why);
  }

void Note(const string message)
  {
   if(message == g_note)
      return;
   g_note = message;
   Print("Pulse Follower: ", message);
   Comment("Pulse Follower: ", message);
  }
//+------------------------------------------------------------------+
