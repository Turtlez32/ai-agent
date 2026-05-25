import sys
import os
import io
import json
import contextlib
import urllib.request

# Security: confine list_directory_contents to this base directory and its descendants
# Set to the current working directory when the script starts
SAFE_BASE_DIR = os.path.abspath(os.getcwd())

# Security: cap the runtime of the Python interpreter tool (seconds)
PYTHON_EXEC_TIMEOUT = 5

def list_directory_contents(path: str = ".") -> str:
    """Lists files and directories within a path, constrained to the safe base directory."""
    try:
        # Resolve to an absolute path and verify it sits inside SAFE_BASE_DIR
        # This blocks traversal attempts like '../../etc' or absolute paths like '/'
        requested = os.path.abspath(os.path.join(SAFE_BASE_DIR, path))
        if not (requested == SAFE_BASE_DIR or requested.startswith(SAFE_BASE_DIR + os.sep)):
            return (
                f"Error: Access denied. The path '{path}' resolves outside the "
                f"permitted workspace ({SAFE_BASE_DIR})."
            )

        if not os.path.exists(requested):
            return f"Error: The path '{path}' does not exist."

        if not os.path.isdir(requested):
            return f"Error: The path '{path}' is not a directory."

        entries = sorted(os.listdir(requested))
        if not entries:
            return f"The directory '{path}' is empty."

        lines = [f"Contents of '{path}' ({len(entries)} item(s)):"]
        for name in entries:
            full = os.path.join(requested, name)
            if os.path.isdir(full):
                lines.append(f"  [DIR]  {name}/")
            else:
                try:
                    size = os.path.getsize(full)
                    lines.append(f"  [FILE] {name} ({size} bytes)")
                except OSError:
                    lines.append(f"  [FILE] {name}")
        return "\n".join(lines)

    except Exception as e:
        return f"Error listing directory '{path}': {e}"

def execute_python_code(code: str) -> str:
    """Executes a snippet of Python code and returns whatever was printed to stdout.

    This is a learning-only sandbox. exec() is fundamentally unsafe; do not expose this
    tool to untrusted users or networks. The restrictions below stop the casual cases,
    not a determined attacker.
    """
    try:
        # A minimal restricted environment. We strip __builtins__ down to a small
        # whitelist so that, e.g., open(), eval(), and __import__ are not directly
        # available from the snippet's global scope.
        safe_builtins = {
            "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
            "divmod": divmod, "enumerate": enumerate, "filter": filter, "float": float,
            "int": int, "len": len, "list": list, "map": map, "max": max, "min": min,
            "pow": pow, "print": print, "range": range, "repr": repr, "reversed": reversed,
            "round": round, "set": set, "sorted": sorted, "str": str, "sum": sum,
            "tuple": tuple, "zip": zip,
        }
        # Pre-import a couple of safe, useful modules so the model doesn't have to
        import math, statistics
        restricted_globals = {
            "__builtins__": safe_builtins,
            "math": math,
            "statistics": statistics,
        }

        # Capture stdout so we can hand the printed output back to the model
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            exec(code, restricted_globals, {})

        output = buffer.getvalue().strip()
        if not output:
            return "Code executed successfully but produced no output. Use print() to return a value."
        return f"Output:\n{output}"

    except Exception as e:
        return f"Execution error: {type(e).__name__}: {e}"

# A dictionary to easily access the functions by name
TOOL_FUNCTIONS = {
    "execute_python_code": execute_python_code,
    "list_directory_contents": list_directory_contents,
}

# The tools defined in the Ollama JSON schema format
available_tools = [
    {
        "type": "function",
        "function": {
            "name": "list_directory_contents",
            "description": (
                "Lists files and subdirectories inside a path within the user's workspace. "
                "Use this to inspect the environment before answering questions about local files."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": (
                            "A relative path inside the workspace, e.g. '.', 'data', or 'src/utils'. "
                            "Defaults to the workspace root."
                        )
                    }
                },
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "execute_python_code",
            "description": (
                "Runs a short Python snippet and returns whatever it prints to stdout. "
                "Use this for precise arithmetic, string manipulation, or any logic you "
                "would otherwise have to guess at. The snippet must use print() to return a value."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": (
                            "A self-contained Python snippet. The 'math' and 'statistics' "
                            "modules are pre-imported. Always call print() on the final value."
                        )
                    }
                },
                "required": ["code"]
            }
        }
    }
]

def call_ollama(payload):
    """Helper function to call the local Ollama API."""
    url = "http://localhost:11434/api/chat"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json'}
    )
    with urllib.request.urlopen(req) as response:
        return json.loads(response.read().decode('utf-8'))

def main():
    # Allow user prompt to be sent via command line as an arg
    if len(sys.argv) > 1:
        user_query = " ".join(sys.argv[1:])
    else:
        print("Please try again and provide a prompt to use.\n")
        sys.exit(1)

    print("\n[SYSTEM]")
    for tool in TOOL_FUNCTIONS.keys():
        print(f"  ○ {('Tool: ' + tool).ljust(45, '.')} [LOADED]")
    print(f"  ○ {('Workspace: ' + SAFE_BASE_DIR).ljust(45, '.')} [SANDBOXED]")
    print()
    print(f'[PROMPT]\n{user_query}\n')

    # Initial payload to the model
    messages = [{"role": "user", "content": user_query}]
    payload = {
        "model": "gemma4:e2b",
        "messages": messages,
        "tools": available_tools,
        "stream": False
    }

    print("[EXECUTION]")
    print("  ● Querying model...\n")

    try:
        response_data = call_ollama(payload)
    except Exception as e:
        print(f"  └─ [ERROR] Error calling Ollama API: {e}")
        print("  └─ Make sure Ollama is running and the gemma4:e2b model is pulled.")
        return

    message = response_data.get("message", {})

    # Check if the model decided to call tools
    if "tool_calls" in message and message["tool_calls"]:
        print("[TOOL EXECUTION]")

        # Add the model's tool calls to the chat history
        messages.append(message)

        # Execute each tool call
        num_tools = len(message["tool_calls"])
        for i, tool_call in enumerate(message["tool_calls"]):
            function_name = tool_call["function"]["name"]
            arguments = tool_call["function"]["arguments"]

            # Formatting variables for the ASCII tree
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

            # Format arguments safely for display
            # Multi-line code arguments get truncated to a single readable line
            def _short(v):
                if isinstance(v, str):
                    flat = v.replace("\n", "\\n")
                    if len(flat) > 60:
                        flat = flat[:57] + "..."
                    return f"'{flat}'"
                return str(v)

            args_str = ", ".join(f"{k}={_short(v)}" for k, v in arguments.items())

            print(f"  {branch_char} Calling: {function_name}")
            print(f"  {child_pipe}├─ Args: {args_str}")

            if function_name in TOOL_FUNCTIONS:
                func = TOOL_FUNCTIONS[function_name]
                try:
                    # Call the actual Python function with the provided arguments
                    result = func(**arguments)

                    # Clean up multi-line returns so they indent nicely within the tree
                    formatted_result = str(result).replace('\n', f'\n  {child_pipe}      ')
                    print(f"  {child_pipe}└─ Result: {formatted_result}")

                    # Add the tool response to messages history
                    messages.append({
                        "role": "tool",
                        "content": str(result),
                        "name": function_name
                    })
                except TypeError as e:
                    print(f"  {child_pipe}└─ [ERROR] calling function: {e}")
            else:
                print(f"  {child_pipe}└─ [ERROR] Unknown function: {function_name}")

            if not is_last:
                print("  │")

        # Send the tool results back to the model to get the final answer
        print("\n[EXECUTION]")
        print("  ● Synthesizing results...\n")
        payload["messages"] = messages

        try:
            final_response_data = call_ollama(payload)
            print("[RESPONSE]")
            print(final_response_data.get("message", {}).get("content", "") + "\n")
        except Exception as e:
            print(f"  └─ [ERROR] Error calling Ollama API for final response: {e}")
    else:
        # The model answered directly without using any tools
        print("[RESPONSE]")
        print(message.get("content", "") + "\n")

if __name__ == "__main__":
    main()
