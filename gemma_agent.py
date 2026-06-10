import argparse
import importlib
import json
import os
import sys
import urllib.error
import urllib.request

from openai_chat_stream import stream_chat_completion


DEFAULT_BASE_URL = os.environ.get("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1")
DEFAULT_MODEL = os.environ.get("LM_STUDIO_MODEL", "gemma4")
DEFAULT_MODULES = ["api_calling", "cmd_calling", "error_recovery", "daily_reflection_tool"]
DEFAULT_MAX_ITERATIONS = 8


def parse_args():
    parser = argparse.ArgumentParser(
        description="Chat with a local OpenAI-compatible model and let it call Python tools."
    )
    parser.add_argument("prompt", nargs="*", help="The user message to send to the agent.")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Model name exposed by your local server.")
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help="OpenAI-compatible server base URL, e.g. http://127.0.0.1:1234/v1",
    )
    parser.add_argument(
        "--module",
        action="append",
        dest="modules",
        help="Tool module to load. Repeat to add multiple modules.",
    )
    parser.add_argument(
        "--max-iterations",
        type=int,
        default=DEFAULT_MAX_ITERATIONS,
        help="Safety cap for tool-calling loops.",
    )
    parser.add_argument("--list-tools", action="store_true", help="List loaded tools and exit.")
    parser.add_argument("--list-models", action="store_true", help="Query the local server for available models.")
    parser.add_argument("--repl", action="store_true", help="Start an interactive chat loop.")
    return parser.parse_args()


def normalize_base_url(base_url):
    return base_url.rstrip("/")


def load_tool_modules(module_names):
    tool_functions = {}
    tool_schemas = []
    loaded_modules = []
    collisions = []

    for module_name in module_names:
        module = importlib.import_module(module_name)
        loaded_modules.append(module_name)

        module_tools = getattr(module, "TOOL_FUNCTIONS", {})
        module_schemas = getattr(module, "available_tools", [])

        for schema in module_schemas:
            function_name = schema.get("function", {}).get("name")
            if function_name in tool_functions:
                continue
            tool_schemas.append(schema)

        for name, func in module_tools.items():
            if name in tool_functions:
                collisions.append((name, module_name))
                continue
            tool_functions[name] = func

    return loaded_modules, tool_functions, tool_schemas, collisions


def http_json_request(url, payload=None, api_key=None):
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers)

    with urllib.request.urlopen(request) as response:
        return json.loads(response.read().decode("utf-8"))


def fetch_models(base_url, api_key=None):
    return http_json_request(f"{normalize_base_url(base_url)}/models", api_key=api_key)


def chat_completion(base_url, payload, api_key=None, on_event=None):
    if payload.get("stream"):
        return stream_chat_completion(
            f"{normalize_base_url(base_url)}/chat/completions",
            payload=payload,
            api_key=api_key,
            on_event=on_event,
        )
    return http_json_request(
        f"{normalize_base_url(base_url)}/chat/completions",
        payload=payload,
        api_key=api_key,
    )


def parse_tool_arguments(raw_arguments):
    if raw_arguments is None:
        return {}
    if isinstance(raw_arguments, dict):
        return raw_arguments
    if isinstance(raw_arguments, str):
        raw_arguments = raw_arguments.strip()
        if not raw_arguments:
            return {}
        return json.loads(raw_arguments)
    raise ValueError(f"Unsupported tool argument payload: {type(raw_arguments).__name__}")


def dispatch_tool_call(tool_call, tool_functions):
    function = tool_call.get("function", {})
    function_name = function.get("name")

    if function_name not in tool_functions:
        return "error", f"Unknown tool '{function_name}'."

    try:
        arguments = parse_tool_arguments(function.get("arguments"))
    except json.JSONDecodeError as exc:
        return "error", f"Invalid JSON arguments for '{function_name}': {exc}"
    except ValueError as exc:
        return "error", str(exc)

    try:
        result = tool_functions[function_name](**arguments)
        if isinstance(result, (dict, list)):
            return "ok", json.dumps(result)
        return "ok", str(result)
    except TypeError as exc:
        return "error", f"Bad arguments for '{function_name}': {exc}"
    except Exception as exc:
        return "error", f"Tool '{function_name}' failed: {type(exc).__name__}: {exc}"


def print_tool_result(tool_call, status, content):
    function_name = tool_call.get("function", {}).get("name", "unknown")
    raw_arguments = tool_call.get("function", {}).get("arguments")
    if isinstance(raw_arguments, str):
        args_display = raw_arguments
    else:
        args_display = json.dumps(raw_arguments or {})

    print(f"  Tool: {function_name}")
    print(f"  Args: {args_display}")
    label = "Result" if status == "ok" else "Error"
    formatted = content.replace("\n", "\n         ")
    print(f"  {label}: {formatted}\n")


def system_prompt():
    return (
        "You are a local tool-using assistant. "
        "Use the provided tools when they are needed to answer accurately. "
        "When a tool returns an error, explain it clearly and recover if another tool can help. "
        "Do not invent tool outputs."
    )


def run_agent_once(user_message, model, base_url, tool_functions, tool_schemas, max_iterations):
    messages = [
        {"role": "system", "content": system_prompt()},
        {"role": "user", "content": user_message},
    ]

    for iteration in range(1, max_iterations + 1):
        payload = {
            "model": model,
            "messages": messages,
            "tools": tool_schemas,
            "tool_choice": "auto",
            "stream": True,
            "temperature": 0.2,
        }

        response = chat_completion(base_url, payload)
        choice = (response.get("choices") or [{}])[0]
        message = choice.get("message", {})
        tool_calls = message.get("tool_calls") or []

        if tool_calls:
            assistant_message = {
                "role": "assistant",
                "content": message.get("content") or "",
                "tool_calls": tool_calls,
            }
            messages.append(assistant_message)

            print(f"\n[iteration {iteration}]")
            for tool_call in tool_calls:
                status, content = dispatch_tool_call(tool_call, tool_functions)
                print_tool_result(tool_call, status, content)
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tool_call.get("id", ""),
                        "name": tool_call.get("function", {}).get("name", ""),
                        "content": content,
                    }
                )
            continue

        return message.get("content", "").strip() or "[No content returned by the model]"

    return (
        f"Stopped after {max_iterations} iterations because the model kept requesting tools "
        "without producing a final response."
    )


def run_repl(model, base_url, tool_functions, tool_schemas, max_iterations):
    print("Interactive mode. Type 'exit' to quit.\n")
    while True:
        try:
            user_message = input("You: ").strip()
        except EOFError:
            print()
            return

        if not user_message:
            continue
        if user_message.lower() in {"exit", "quit"}:
            return

        try:
            answer = run_agent_once(
                user_message,
                model=model,
                base_url=base_url,
                tool_functions=tool_functions,
                tool_schemas=tool_schemas,
                max_iterations=max_iterations,
            )
        except urllib.error.URLError as exc:
            print(f"Assistant: Could not reach {base_url}: {exc}\n")
            continue

        print(f"Assistant: {answer}\n")


def main():
    args = parse_args()
    modules = args.modules or DEFAULT_MODULES

    try:
        loaded_modules, tool_functions, tool_schemas, collisions = load_tool_modules(modules)
    except ModuleNotFoundError as exc:
        print(f"Failed to import tool module: {exc}")
        sys.exit(1)

    if collisions:
        for tool_name, module_name in collisions:
            print(f"Skipping duplicate tool '{tool_name}' from module '{module_name}'.")

    if args.list_tools:
        print("Loaded modules:")
        for module_name in loaded_modules:
            print(f"  - {module_name}")
        print("\nAvailable tools:")
        for tool_name in sorted(tool_functions):
            print(f"  - {tool_name}")
        return

    if args.list_models:
        try:
            models_response = fetch_models(args.base_url)
        except urllib.error.URLError as exc:
            print(f"Could not reach {args.base_url}: {exc}")
            sys.exit(1)

        for model in models_response.get("data", []):
            print(model.get("id", "<unknown>"))
        return

    if args.repl:
        run_repl(
            model=args.model,
            base_url=args.base_url,
            tool_functions=tool_functions,
            tool_schemas=tool_schemas,
            max_iterations=args.max_iterations,
        )
        return

    if not args.prompt:
        print("Provide a prompt or use --repl.")
        sys.exit(1)

    user_message = " ".join(args.prompt)
    try:
        answer = run_agent_once(
            user_message,
            model=args.model,
            base_url=args.base_url,
            tool_functions=tool_functions,
            tool_schemas=tool_schemas,
            max_iterations=args.max_iterations,
        )
    except urllib.error.URLError as exc:
        print(f"Could not reach {args.base_url}: {exc}")
        sys.exit(1)

    print(answer)


if __name__ == "__main__":
    main()
