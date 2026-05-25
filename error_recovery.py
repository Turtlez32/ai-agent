import sys
import json
import datetime
import random
import urllib.request
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MODEL_NAME = "gemma4:e2b"
MAX_ITERATIONS = 6

# Toggle this to simulate the geocoding service being down. When True,
# get_local_time will fail unpredictably to demonstrate graceful degradation.
SIMULATE_GEOCODING_OUTAGE = False

# Static data (kept offline so the demo always runs)
CITY_DATA = {
    "london":     {"timezone": "Europe/London",       "population": 8_982_000},
    "tokyo":      {"timezone": "Asia/Tokyo",          "population": 13_960_000},
    "sao paulo":  {"timezone": "America/Sao_Paulo",   "population": 12_330_000},
    "paris":      {"timezone": "Europe/Paris",        "population":  2_161_000},
    "new york":   {"timezone": "America/New_York",    "population":  8_336_000},
    "sydney":     {"timezone": "Australia/Sydney",    "population":  5_312_000},
    "mumbai":     {"timezone": "Asia/Kolkata",        "population": 20_410_000},
}

WEATHER_DATA = {
    "london":    {"temp_c": 14, "conditions": "overcast with light rain"},
    "tokyo":     {"temp_c": 22, "conditions": "clear skies"},
    "sao paulo": {"temp_c": 27, "conditions": "warm and humid"},
    "paris":     {"temp_c": 16, "conditions": "partly cloudy"},
    "new york":  {"temp_c": 19, "conditions": "sunny"},
    "sydney":    {"temp_c": 21, "conditions": "scattered clouds"},
    "mumbai":    {"temp_c": 31, "conditions": "hot and humid"},
}

EXCHANGE_RATES = {
    "USD": 1.00,
    "EUR": 0.92,
    "GBP": 0.79,
    "JPY": 156.40,
    "BRL": 5.12,
    "CAD": 1.37,
    "AUD": 1.51,
    "INR": 83.20,
}

# Cached timezone fallback used when the geocoding service is unavailable
TIMEZONE_FALLBACK_CACHE = {
    "london":     "Europe/London",
    "tokyo":      "Asia/Tokyo",
    "sao paulo":  "America/Sao_Paulo",
    "paris":      "Europe/Paris",
    "new york":   "America/New_York",
}

class ToolUnavailableError(Exception):
    """Raised when an upstream service is temporarily unavailable."""
    pass

def get_weather(city: str) -> str:
    """Returns current weather conditions for a known city."""
    key = city.lower().strip()
    if key not in WEATHER_DATA:
        raise ValueError(
            f"Unknown city: '{city}'. Known cities: {', '.join(sorted(WEATHER_DATA.keys()))}."
        )
    data = WEATHER_DATA[key]
    return f"The weather in {city.title()} is {data['conditions']} with a temperature of {data['temp_c']}°C."

def get_local_time(city: str) -> str:
    """Returns the current local time for a city, with a cached fallback."""
    key = city.lower().strip()

    # Simulate an upstream geocoding service that may fail unpredictably
    if SIMULATE_GEOCODING_OUTAGE and random.random() < 0.6:
        # Try the cache as a graceful degradation path
        if key in TIMEZONE_FALLBACK_CACHE:
            tz_name = TIMEZONE_FALLBACK_CACHE[key]
            now = datetime.datetime.now(ZoneInfo(tz_name))
            return (
                f"[cached] The current local time in {city.title()} is "
                f"{now.strftime('%H:%M on %A, %B %d, %Y')} ({tz_name}). "
                "Note: geocoding service is currently unavailable; this value is from the local cache."
            )
        raise ToolUnavailableError(
            f"Geocoding service is unavailable and '{city}' is not in the local cache. "
            "Please try again later or use a city from the cache: "
            f"{', '.join(sorted(TIMEZONE_FALLBACK_CACHE.keys()))}."
        )

    if key not in CITY_DATA:
        raise ValueError(
            f"Unknown city: '{city}'. Known cities: {', '.join(sorted(CITY_DATA.keys()))}."
        )
    tz_name = CITY_DATA[key]["timezone"]
    try:
        now = datetime.datetime.now(ZoneInfo(tz_name))
    except ZoneInfoNotFoundError:
        raise ToolUnavailableError(
            f"Timezone data for '{tz_name}' is not installed on this system. "
            "Install the 'tzdata' package and try again."
        )
    return f"The current local time in {city.title()} is {now.strftime('%H:%M on %A, %B %d, %Y')} ({tz_name})."

def convert_currency(amount: float, from_currency: str, to_currency: str) -> str:
    """Converts an amount between two supported currencies."""
    # Defensive type coercion: the model sometimes sends numbers as strings
    try:
        amount = float(amount)
    except (TypeError, ValueError):
        raise ValueError(f"'amount' must be a number, got: {amount!r}")

    src = str(from_currency).upper().strip()
    dst = str(to_currency).upper().strip()

    if src not in EXCHANGE_RATES:
        raise ValueError(f"Unsupported source currency '{src}'. Supported: {', '.join(EXCHANGE_RATES)}.")
    if dst not in EXCHANGE_RATES:
        raise ValueError(f"Unsupported target currency '{dst}'. Supported: {', '.join(EXCHANGE_RATES)}.")

    amount_in_usd = amount / EXCHANGE_RATES[src]
    converted = amount_in_usd * EXCHANGE_RATES[dst]
    return f"{amount:,.2f} {src} is equal to {converted:,.2f} {dst}."

def get_city_population(city: str) -> str:
    """Returns the population of a known city."""
    key = city.lower().strip()
    if key not in CITY_DATA:
        raise ValueError(
            f"Unknown city: '{city}'. Known cities: {', '.join(sorted(CITY_DATA.keys()))}."
        )
    pop = CITY_DATA[key]["population"]
    return f"The population of {city.title()} is approximately {pop:,}."

# Tool registry and Ollama-compliant schemas
TOOL_FUNCTIONS = {
    "get_weather":         get_weather,
    "get_local_time":      get_local_time,
    "convert_currency":    convert_currency,
    "get_city_population": get_city_population,
}

available_tools = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "Gets the current weather conditions and temperature for a specific city. Use this for any weather-related question.",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {
                        "type": "string",
                        "description": "The city name, e.g. London or Tokyo."
                    }
                },
                "required": ["city"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_local_time",
            "description": "Gets the current local time for a specific city. Use this for any question about what time it is somewhere.",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {
                        "type": "string",
                        "description": "The city name, e.g. Paris or New York."
                    }
                },
                "required": ["city"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "convert_currency",
            "description": "Converts a specific amount of money from one currency to another using fixed exchange rates.",
            "parameters": {
                "type": "object",
                "properties": {
                    "amount": {
                        "type": "number",
                        "description": "The amount of money to convert."
                    },
                    "from_currency": {
                        "type": "string",
                        "description": "The 3-letter ISO code to convert from, e.g. USD."
                    },
                    "to_currency": {
                        "type": "string",
                        "description": "The 3-letter ISO code to convert to, e.g. JPY."
                    }
                },
                "required": ["amount", "from_currency", "to_currency"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_city_population",
            "description": "Gets the approximate population of a specific city.",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {
                        "type": "string",
                        "description": "The city name, e.g. Mumbai or Sydney."
                    }
                },
                "required": ["city"]
            }
        }
    },
]

def call_ollama(payload):
    """Helper function to call the local Ollama API."""
    url = "http://localhost:11434/api/chat"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as response:
        return json.loads(response.read().decode("utf-8"))

def dispatch_tool_call(tool_call):
    """
    Execute a single tool call, returning a (status, content) pair.
    All exceptions are caught and returned as error strings so the model can
    decide how to recover instead of crashing the agent loop.
    """
    function_name = tool_call["function"]["name"]
    arguments = tool_call["function"]["arguments"] or {}

    # Defense 1: validate the tool name against the registry
    if function_name not in TOOL_FUNCTIONS:
        return "error", (
            f"Unknown tool '{function_name}'. "
            f"Valid tools are: {', '.join(TOOL_FUNCTIONS.keys())}."
        )

    func = TOOL_FUNCTIONS[function_name]

    # Defense 2: catch argument errors (wrong types, missing or extra args)
    try:
        result = func(**arguments)
        return "ok", str(result)
    except TypeError as e:
        return "error", f"Bad arguments for {function_name}: {e}"
    except ValueError as e:
        return "error", str(e)
    except ToolUnavailableError as e:
        return "error", f"Tool temporarily unavailable: {e}"
    except Exception as e:
        return "error", f"Unexpected error in {function_name}: {type(e).__name__}: {e}"

def print_tool_calls(tool_calls):
    """Print a tree of tool calls, executing each and showing the result inline."""
    tool_messages = []
    num_tools = len(tool_calls)

    for i, tool_call in enumerate(tool_calls):
        function_name = tool_call["function"]["name"]
        arguments = tool_call["function"]["arguments"] or {}

        is_first = (i == 0)
        is_last = (i == num_tools - 1)

        if num_tools == 1:
            branch_char = "└──"
            child_pipe = "   "
        elif is_first:
            branch_char = "┌──"
            child_pipe = "│  "
        elif is_last:
            branch_char = "└──"
            child_pipe = "   "
        else:
            branch_char = "├──"
            child_pipe = "│  "

        args_str = ", ".join(
            f"{k}='{v}'" if isinstance(v, str) else f"{k}={v}"
            for k, v in arguments.items()
        )

        print(f"  {branch_char} Calling: {function_name}")
        print(f"  {child_pipe}├─ Args: {args_str}")

        status, content = dispatch_tool_call(tool_call)

        label = "Result" if status == "ok" else "[ERROR]"
        formatted = content.replace("\n", f"\n  {child_pipe}   ")
        print(f"  {child_pipe}└─ {label}: {formatted}")

        tool_messages.append({
            "role": "tool",
            "name": function_name,
            "content": content,
        })

        if not is_last:
            print("  │")

    return tool_messages

def run_agent(user_query):
    """
    Run a multi-turn agent loop:
      1. Send messages to the model.
      2. If it emits tool calls, execute every one of them, append results, loop.
      3. If it emits plain text, that's the final answer.
      4. Stop after MAX_ITERATIONS no matter what.
    """
    messages = [{"role": "user", "content": user_query}]

    for iteration in range(1, MAX_ITERATIONS + 1):
        payload = {
            "model": MODEL_NAME,
            "messages": messages,
            "tools": available_tools,
            "stream": False,
        }

        print(f"[EXECUTION — iteration {iteration}]")
        print("  ● Querying model...\n")

        try:
            response_data = call_ollama(payload)
        except Exception as e:
            print(f"  └─ [ERROR] Error calling Ollama API: {e}")
            print(f"  └─ Make sure Ollama is running and {MODEL_NAME} is pulled.")
            return

        message = response_data.get("message", {})
        tool_calls = message.get("tool_calls") or []

        # Branch A: the model wants to use tools
        if tool_calls:
            print(f"[TOOL EXECUTION — {len(tool_calls)} call(s)]")
            messages.append(message)
            tool_messages = print_tool_calls(tool_calls)
            messages.extend(tool_messages)
            print()
            continue

        # Branch B: the model produced a final answer
        print("[RESPONSE]")
        print(message.get("content", "") + "\n")
        return

    # Safety rail: we exhausted MAX_ITERATIONS without a final answer
    print("[RESPONSE]")
    print(
        f"Hit the {MAX_ITERATIONS}-iteration cap without a final answer. "
        "This usually means the model is stuck in a tool-calling loop. "
        "Try simplifying the query.\n"
    )

def main():
    if len(sys.argv) > 1:
        user_query = " ".join(sys.argv[1:])
    else:
        print("Please try again and provide a prompt to use.\n")
        sys.exit(1)

    print("\n[SYSTEM]")
    for tool in TOOL_FUNCTIONS.keys():
        print(f"  ○ {('Tool: ' + tool).ljust(45, '.')} [LOADED]")
    print(f"  ○ {('Max iterations: ' + str(MAX_ITERATIONS)).ljust(45, '.')} [SET]")
    if SIMULATE_GEOCODING_OUTAGE:
        print(f"  ○ {'Geocoding outage simulation'.ljust(45, '.')} [ON]")
    print()
    print(f"[PROMPT]\n{user_query}\n")

    run_agent(user_query)

if __name__ == "__main__":
    main()
