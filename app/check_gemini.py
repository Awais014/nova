from pathlib import Path

import httpx
from dotenv import load_dotenv

BASE = Path(__file__).resolve().parent.parent


def main() -> int:
    load_dotenv(BASE / ".env")
    from . import assistant

    if not assistant.API_KEY or not assistant.API_KEY.strip():
        print("GEMINI_API_KEY is missing or blank. Add it to the project .env file.")
        return 2

    try:
        response = assistant._call(
            "You are a connection test. Reply with exactly GEMINI_OK.",
            [{"role": "user", "content": "Reply with exactly GEMINI_OK."}],
            max_tokens=20,
        )
    except httpx.HTTPStatusError as exc:
        try:
            payload = exc.response.json()
            detail = payload.get("error", {}).get("message", "")
        except (ValueError, AttributeError, TypeError):
            detail = ""
        if exc.response.status_code == 404:
            print(f"Gemini model '{assistant.MODEL}' was not found or is unavailable to this API key.")
            print("Set ASSISTANT_MODEL to a model enabled for your Gemini API key.")
        else:
            print(
                f"Gemini returned HTTP {exc.response.status_code}. "
                "Check the API key, model name, and Gemini API access."
            )
        if detail:
            print(f"Details: {detail[:300]}")
        return 1
    except httpx.RequestError:
        print("Could not reach Gemini. Check your internet connection and try again.")
        return 1
    except (KeyError, IndexError, TypeError, ValueError):
        print("Gemini returned an unexpected response. Check the configured model.")
        return 1

    if not response.strip():
        print("Gemini responded but returned no text.")
        return 1

    print(f"Gemini API is responding for model {assistant.MODEL}.")
    print(f"Response: {response.strip()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
