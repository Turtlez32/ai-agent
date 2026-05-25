import argparse
import json
import sys
import urllib.error

from homelab_agent import (
    DEFAULT_BASE_URL,
    DEFAULT_MAX_ITERATIONS,
    DEFAULT_MODEL,
    list_tools,
    run_agent,
    run_agent_with_trace,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Talk to Ollama and let it use homelab tools directly.")
    parser.add_argument("prompt", nargs="*", help="Prompt to send to the assistant.")
    parser.add_argument("-p", "--print", dest="prompt_text", help="Single prompt to run non-interactively.")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Model name exposed by Ollama.")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="Ollama OpenAI-compatible base URL.")
    parser.add_argument("--max-iterations", type=int, default=DEFAULT_MAX_ITERATIONS, help="Tool loop cap.")
    parser.add_argument("--repl", action="store_true", help="Start an interactive chat session.")
    parser.add_argument("--list-tools", action="store_true", help="List available homelab tools and exit.")
    parser.add_argument("--verbose", action="store_true", help="Print tool calls as they happen.")
    parser.add_argument("--json", action="store_true", help="Return structured JSON output.")
    parser.add_argument(
        "--think",
        choices=["true", "false"],
        default="false",
        help="Pass through Ollama thinking preference.",
    )
    return parser.parse_args()


def print_tool_catalog() -> None:
    print("Available tools:")
    for tool in list_tools():
        function = tool["function"]
        print(f"  - {function['name']}: {function['description']}")


def run_repl(args: argparse.Namespace) -> None:
    print(f"Model: {args.model}")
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
            answer = run_agent(
                user_message=user_message,
                model=args.model,
                base_url=args.base_url,
                max_iterations=args.max_iterations,
                think=args.think == "true",
                on_tool_call=(
                    lambda tool_name, tool_result: print(f"[tool] {tool_name}\n{tool_result}\n")
                    if args.verbose
                    else None
                ),
            )
        except urllib.error.URLError as exc:
            print(f"Assistant: Could not reach {args.base_url}: {exc}\n")
            continue

        print(f"Assistant: {answer}\n")


def main() -> None:
    args = parse_args()

    if args.list_tools:
        print_tool_catalog()
        return

    if args.repl:
        if args.json:
            print("--json is only supported for non-interactive prompts.")
            sys.exit(1)
        run_repl(args)
        return

    if args.prompt_text and args.prompt:
        print("Use either positional prompt text or -p/--print, not both.")
        sys.exit(1)

    user_message = args.prompt_text or " ".join(args.prompt)
    if not user_message:
        print("Provide a prompt or use --repl.")
        sys.exit(1)

    try:
        if args.json:
            result = run_agent_with_trace(
                user_message=user_message,
                model=args.model,
                base_url=args.base_url,
                max_iterations=args.max_iterations,
                think=args.think == "true",
            )
            print(json.dumps(result, indent=2))
            return

        answer = run_agent(
            user_message=user_message,
            model=args.model,
            base_url=args.base_url,
            max_iterations=args.max_iterations,
            think=args.think == "true",
            on_tool_call=(
                lambda tool_name, tool_result: print(f"[tool] {tool_name}\n{tool_result}\n")
                if args.verbose
                else None
            ),
        )
    except urllib.error.URLError as exc:
        print(f"Could not reach {args.base_url}: {exc}")
        sys.exit(1)

    print(answer)


if __name__ == "__main__":
    main()
