//+------------------------------------------------------------------+
//| PulseBridge.mq5                                                  |
//| Read-only market data bridge for Pulse Charts.                   |
//|                                                                  |
//| Attach it to any one chart. It asks the local Pulse Charts       |
//| service what to read and answers with candles, quotes, ticks and |
//| the order book for any broker symbol, and with the list of past  |
//| deals for the journal. It contains no trading calls.             |
//+------------------------------------------------------------------+
#property copyright "Pulse Charts"
#property version   "1.20"
#property description "Read-only market data bridge for Pulse Charts."
#property description "Allow the address below in Tools > Options > Expert Advisors."

input string InpAddress = "http://127.0.0.1:8424"; // Pulse Charts address

#define PROTOCOL        "1"
#define EA_VERSION      "1.20"
#define TIMER_MS        100
#define HTTP_TIMEOUT_MS 5000
#define RETRY_MS        1000
#define MAX_BARS        5000
#define MAX_TICKS       10000
#define BOOK_IDLE_MS    30000 // stop listening to an order book nobody looks at

string g_session;       // stays the same while the EA is on this chart
string g_outbox;        // results waiting for the next request
string g_note;          // last message shown, so the log is not flooded
ulong  g_retry_at;
string g_books[];       // order books this EA listens to
ulong  g_book_used[];

//+------------------------------------------------------------------+
int OnInit()
  {
   g_session  = IntegerToString(ChartID());
   g_outbox   = "";
   g_note     = "";
   g_retry_at = 0;
   if(!EventSetMillisecondTimer(TIMER_MS))
     {
      Print("Pulse Bridge: could not start the timer, error ", GetLastError());
      return(INIT_FAILED);
     }
   Note("connecting to " + InpAddress);
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   for(int i = 0; i < ArraySize(g_books); i++)
      MarketBookRelease(g_books[i]);
   Comment("");
  }

void OnTimer()
  {
   if(GetTickCount64() < g_retry_at)
      return;
   // The service holds an idle request for up to a second, so this is not a busy loop.
   // Results go straight back instead of waiting for the next timer event.
   for(int i = 0; i < 4 && !IsStopped(); i++)
      if(!Exchange() || g_outbox == "")
         break;
   ReleaseIdleBooks();
  }

//+------------------------------------------------------------------+
//| One round trip: send results, receive the next requests          |
//+------------------------------------------------------------------+
bool Exchange()
  {
   string body = "PULSE\t" + PROTOCOL + "\t" + g_session
                 + "\t" + Clean(AccountInfoString(ACCOUNT_SERVER))
                 + "\t" + Clean(AccountInfoString(ACCOUNT_COMPANY))
                 + "\t" + (TerminalInfoInteger(TERMINAL_CONNECTED) ? "1" : "0")
                 + "\t" + IntegerToString((long)TimeTradeServer())
                 + "\t" + EA_VERSION
                 + "\t" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD)) + "\n"
                 + g_outbox;
   g_outbox = "";

   char   data[];
   char   result[];
   string result_headers = "";
   int size = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8) - 1; // without the final zero
   ArrayResize(data, size);

   ResetLastError();
   int status = WebRequest("POST", InpAddress + "/bridge",
                           "Content-Type: text/plain; charset=utf-8\r\nX-Pulse-Bridge: 1\r\n",
                           HTTP_TIMEOUT_MS, data, result, result_headers);
   if(status != 200)
     {
      int error = GetLastError();
      g_retry_at = GetTickCount64() + RETRY_MS;
      if(error == 4014)
         Note("BLOCKED. Open Tools > Options > Expert Advisors, tick 'Allow WebRequest for listed URL' and add " + InpAddress);
      else
         Note("waiting for the Pulse Charts service at " + InpAddress
              + " (HTTP " + IntegerToString(status) + ", error " + IntegerToString(error) + ")");
      return(false);
     }

   string lines[];
   int total = StringSplit(CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8), '\n', lines);
   if(total < 1 || lines[0] != "OK")
     {
      g_retry_at = GetTickCount64() + RETRY_MS;
      if(total > 0 && lines[0] == "WAIT")
         Note("another chart or terminal is already feeding Pulse Charts. Remove that one or this one.");
      else
         Note(total > 0 ? lines[0] : "empty reply from the service");
      return(false);
     }
   Note("connected to Pulse Charts");
   for(int i = 1; i < total; i++)
      if(StringLen(lines[i]) > 0)
         HandleJob(lines[i]);
   return(true);
  }

//+------------------------------------------------------------------+
//| Job line: id, command, arguments                                 |
//+------------------------------------------------------------------+
void HandleJob(const string line)
  {
   string f[];
   int n = StringSplit(line, '\t', f);
   if(n < 2)
      return;
   if(f[1] == "BARS" && n >= 9)
      SendBars(f);
   else if(f[1] == "QUOTES")
      SendQuotes(f, n);
   else if(f[1] == "SYMBOLS")
      SendSymbols(f[0]);
   else if(f[1] == "BOOK" && n >= 3)
      SendBook(f[0], f[2]);
   else if(f[1] == "TICKS" && n >= 5)
      SendTicks(f[0], f[2], StringToInteger(f[3]), StringToInteger(f[4]));
   else if(f[1] == "DEALS" && n >= 4)
      SendDeals(f[0], (datetime)StringToInteger(f[2]), (datetime)StringToInteger(f[3]));
   else
      Fail(f[0], "COMMAND", f[1]);
  }

// id BARS symbol timeframe mode time count tick opens
void SendBars(string &f[])
  {
   string id     = f[0];
   string symbol = f[2];
   ENUM_TIMEFRAMES tf;
   if(!ParseTimeframe(f[3], tf))
     {
      Fail(id, "TIMEFRAME", f[3]);
      return;
     }
   // A symbol has to be in Market Watch before MT5 streams quotes and history for it.
   if(!SymbolSelect(symbol, true))
     {
      Fail(id, "SYMBOL", symbol);
      return;
     }
   datetime time  = (datetime)StringToInteger(f[5]);
   int      count = (int)MathMin(StringToInteger(f[6]), MAX_BARS);

   MqlRates rates[];
   int copied;
   ResetLastError();
   if(f[4] == "before")
      copied = CopyRates(symbol, tf, time, count, rates);
   else if(f[4] == "since")
     {
      datetime until = (datetime)((long)TimeTradeServer() + 86400);
      copied = CopyRates(symbol, tf, time, until, rates);
     }
   else
      copied = CopyRates(symbol, tf, 0, count, rates);
   int  error  = GetLastError();
   bool synced = (bool)SeriesInfoInteger(symbol, tf, SERIES_SYNCHRONIZED);
   // Paging past the oldest candle is a normal end of history. No candles at all is a failure.
   if(copied <= 0 && f[4] != "before")
     {
      Fail(id, IntegerToString(error), "");
      return;
     }

   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   string rows = "BEGIN\t" + id + "\nI\t" + IntegerToString(digits) + "\t" + (synced ? "1" : "0") + "\n";
   for(int i = (int)MathMax(0, copied - MAX_BARS); i < copied; i++)
      rows += "B\t" + IntegerToString((long)rates[i].time)
             + "\t" + DoubleToString(rates[i].open, digits)
             + "\t" + DoubleToString(rates[i].high, digits)
             + "\t" + DoubleToString(rates[i].low, digits)
             + "\t" + DoubleToString(rates[i].close, digits)
             + "\t" + IntegerToString(rates[i].tick_volume) + "\n";
   if(f[7] == "1")
      rows += TickRow(symbol);
   if(f[8] == "1")
      rows += OpenRow(symbol, PERIOD_W1, "W1", digits) + OpenRow(symbol, PERIOD_MN1, "MN1", digits);
   g_outbox += rows + "END\t" + id + "\n";
  }

// The open of the broker's current weekly or monthly candle, whatever the chart timeframe is.
string OpenRow(const string symbol, const ENUM_TIMEFRAMES tf, const string name, const int digits)
  {
   MqlRates bar[];
   if(CopyRates(symbol, tf, 0, 1, bar) != 1)
      return("");
   return("O\t" + name + "\t" + IntegerToString((long)bar[0].time) + "\t" + DoubleToString(bar[0].open, digits) + "\n");
  }

string TickRow(const string symbol)
  {
   MqlTick tick;
   if(!SymbolInfoTick(symbol, tick))
      return("");
   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   return("T\t" + symbol + "\t" + DoubleToString(tick.bid, digits) + "\t" + DoubleToString(tick.ask, digits)
          + "\t" + IntegerToString(tick.time_msc) + "\t" + IntegerToString(digits) + "\n");
  }

// id QUOTES symbol symbol ...
void SendQuotes(string &f[], const int n)
  {
   string rows = "BEGIN\t" + f[0] + "\n";
   for(int i = 2; i < n; i++)
      if(SymbolSelect(f[i], true))
         rows += TickRow(f[i]);
   g_outbox += rows + "END\t" + f[0] + "\n";
  }

//+------------------------------------------------------------------+
//| Every symbol the broker offers, with what is needed to size a    |
//| practice trade                                                   |
//+------------------------------------------------------------------+
void SendSymbols(const string id)
  {
   string rows = "BEGIN\t" + id + "\n";
   int total = SymbolsTotal(false);
   for(int i = 0; i < total; i++)
     {
      string name = SymbolName(i, false);
      if(SymbolInfoInteger(name, SYMBOL_CUSTOM))
         continue; // made on this computer, not by the broker
      rows += "S\t" + Clean(name)
             + "\t" + Clean(SymbolInfoString(name, SYMBOL_CURRENCY_BASE))
             + "\t" + Clean(SymbolInfoString(name, SYMBOL_CURRENCY_PROFIT))
             + "\t" + IntegerToString(SymbolInfoInteger(name, SYMBOL_TRADE_CALC_MODE))
             + "\t" + IntegerToString(SymbolInfoInteger(name, SYMBOL_TRADE_MODE))
             + "\t" + IntegerToString(SymbolInfoInteger(name, SYMBOL_DIGITS))
             + "\t" + Clean(SymbolInfoString(name, SYMBOL_DESCRIPTION))
             + "\t" + Clean(SymbolInfoString(name, SYMBOL_PATH))
             + "\t" + DoubleToString(SymbolInfoDouble(name, SYMBOL_TRADE_CONTRACT_SIZE), 4)
             + "\t" + DoubleToString(SymbolInfoDouble(name, SYMBOL_VOLUME_STEP), 4) + "\n";
     }
   g_outbox += rows + "END\t" + id + "\n";
  }

//+------------------------------------------------------------------+
//| Order book. Many forex brokers do not publish one: the reply is  |
//| then empty, which is not an error.                               |
//+------------------------------------------------------------------+
void SendBook(const string id, const string symbol)
  {
   if(!SymbolSelect(symbol, true))
     {
      Fail(id, "SYMBOL", symbol);
      return;
     }
   int at = -1;
   for(int i = 0; i < ArraySize(g_books); i++)
      if(g_books[i] == symbol)
         at = i;
   if(at < 0 && MarketBookAdd(symbol))
     {
      at = ArraySize(g_books);
      ArrayResize(g_books, at + 1);
      ArrayResize(g_book_used, at + 1);
      g_books[at] = symbol;
     }
   string rows = "BEGIN\t" + id + "\n" + TickRow(symbol);
   if(at >= 0)
     {
      g_book_used[at] = GetTickCount64();
      MqlBookInfo book[];
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      if(MarketBookGet(symbol, book))
         for(int i = 0; i < ArraySize(book); i++)
           {
            bool sell = book[i].type == BOOK_TYPE_SELL || book[i].type == BOOK_TYPE_SELL_MARKET;
            double volume = book[i].volume_real > 0 ? book[i].volume_real : (double)book[i].volume;
            rows += "K\t" + (sell ? "sell" : "buy") + "\t" + DoubleToString(book[i].price, digits) + "\t" + DoubleToString(volume, 2) + "\n";
           }
     }
   g_outbox += rows + "END\t" + id + "\n";
  }

void ReleaseIdleBooks()
  {
   for(int i = ArraySize(g_books) - 1; i >= 0; i--)
     {
      if(GetTickCount64() - g_book_used[i] < BOOK_IDLE_MS)
         continue;
      MarketBookRelease(g_books[i]);
      int last = ArraySize(g_books) - 1;
      g_books[i] = g_books[last];
      g_book_used[i] = g_book_used[last];
      ArrayResize(g_books, last);
      ArrayResize(g_book_used, last);
     }
  }

//+------------------------------------------------------------------+
//| Ticks from one moment up to another, both in milliseconds        |
//+------------------------------------------------------------------+
void SendTicks(const string id, const string symbol, const long from, const long until)
  {
   if(!SymbolSelect(symbol, true))
     {
      Fail(id, "SYMBOL", symbol);
      return;
     }
   MqlTick ticks[];
   ResetLastError();
   int copied = CopyTicks(symbol, ticks, COPY_TICKS_ALL, (ulong)from, MAX_TICKS);
   if(copied < 0)
     {
      Fail(id, IntegerToString(GetLastError()), "ticks");
      return;
     }
   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS), sent = 0;
   string rows = "";
   for(int i = 0; i < copied && ticks[i].time_msc < until; i++)
     {
      rows += "X\t" + IntegerToString(ticks[i].time_msc)
             + "\t" + DoubleToString(ticks[i].bid, digits)
             + "\t" + DoubleToString(ticks[i].ask, digits)
             + "\t" + DoubleToString(ticks[i].last, digits)
             + "\t" + DoubleToString(ticks[i].volume_real, 2)
             + "\t" + IntegerToString(ticks[i].flags) + "\n";
      sent++;
     }
   // A full page that did not reach the end means that there is more.
   bool complete = copied < MAX_TICKS || sent < copied;
   g_outbox += "BEGIN\t" + id + "\nI\t" + (complete ? "1" : "0") + "\n" + rows + "END\t" + id + "\n";
  }

//+------------------------------------------------------------------+
//| Past deals of this account, for the journal                      |
//+------------------------------------------------------------------+
void SendDeals(const string id, const datetime from, const datetime until)
  {
   if(!HistorySelect(from, until))
     {
      Fail(id, IntegerToString(GetLastError()), "history");
      return;
     }
   string rows = "BEGIN\t" + id + "\nA\t" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
                 + "\t" + Clean(AccountInfoString(ACCOUNT_CURRENCY))
                 + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2)
                 + "\t" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "\n";
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      if(deal == 0)
         continue;
      rows += "D\t" + IntegerToString((long)deal)
             + "\t" + IntegerToString(HistoryDealGetInteger(deal, DEAL_POSITION_ID))
             + "\t" + IntegerToString(HistoryDealGetInteger(deal, DEAL_TIME))
             + "\t" + IntegerToString(HistoryDealGetInteger(deal, DEAL_TYPE))
             + "\t" + IntegerToString(HistoryDealGetInteger(deal, DEAL_ENTRY))
             + "\t" + Clean(HistoryDealGetString(deal, DEAL_SYMBOL))
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_VOLUME), 4)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_PRICE), 6)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_COMMISSION) + HistoryDealGetDouble(deal, DEAL_FEE), 2)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_SWAP), 2)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_PROFIT), 2)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_SL), 6)
             + "\t" + DoubleToString(HistoryDealGetDouble(deal, DEAL_TP), 6)
             + "\t" + Clean(HistoryDealGetString(deal, DEAL_COMMENT)) + "\n";
     }
   g_outbox += rows + "END\t" + id + "\n";
  }

bool ParseTimeframe(const string name, ENUM_TIMEFRAMES &tf)
  {
   ENUM_TIMEFRAMES all[] = {PERIOD_M1, PERIOD_M2, PERIOD_M3, PERIOD_M4, PERIOD_M5, PERIOD_M6, PERIOD_M10, PERIOD_M12, PERIOD_M15, PERIOD_M20, PERIOD_M30,
                            PERIOD_H1, PERIOD_H2, PERIOD_H3, PERIOD_H4, PERIOD_H6, PERIOD_H8, PERIOD_H12, PERIOD_D1, PERIOD_W1, PERIOD_MN1};
   for(int i = 0; i < ArraySize(all); i++)
      if("PERIOD_" + name == EnumToString(all[i]))
        {
         tf = all[i];
         return(true);
        }
   return(false);
  }

void Fail(const string id, const string code, const string detail)
  {
   g_outbox += "FAIL\t" + id + "\t" + code + "\t" + Clean(detail) + "\n";
  }

// Tabs and line breaks separate fields, so they cannot appear inside one.
string Clean(const string text)
  {
   string s = text;
   StringReplace(s, "\t", " ");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return(s);
  }

void Note(const string message)
  {
   if(message == g_note)
      return;
   g_note = message;
   Print("Pulse Bridge: ", message);
   Comment("Pulse Bridge: ", message);
  }
//+------------------------------------------------------------------+
