"""Server-only configuration; credentials are never part of public app settings."""

import os
from typing import ClassVar, Final, Self

from pydantic import BaseModel, ConfigDict, HttpUrl, SecretStr, model_validator

DEFAULT_SENDER_NAME: Final = "Activity Mapper"


class EmailSettings(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(frozen=True, extra="forbid")
    api_key: SecretStr = SecretStr("")
    sender_email: str = ""
    sender_name: str = DEFAULT_SENDER_NAME
    app_url: HttpUrl = HttpUrl("https://decamark.vercel.app")
    enabled: bool = False
    sandbox: bool = False

    @model_validator(mode="after")
    def validate_enabled(self) -> Self:
        if self.enabled and (not self.api_key.get_secret_value() or "@" not in self.sender_email):
            msg = "Email delivery requires BREVO_API_KEY and BREVO_SENDER_EMAIL"
            raise ValueError(msg)
        if self.app_url.scheme != "https" and self.app_url.host not in {"localhost", "127.0.0.1"}:
            msg = "EMAIL_APP_URL must use HTTPS outside loopback development"
            raise ValueError(msg)
        return self

    @classmethod
    def from_environment(cls) -> Self:
        api_key = os.environ.get("BREVO_API_KEY", "")
        sender_email = os.environ.get("BREVO_SENDER_EMAIL", "")
        return cls.model_validate(
            {
                "api_key": SecretStr(api_key),
                "sender_email": sender_email,
                "sender_name": os.environ.get("BREVO_SENDER_NAME", DEFAULT_SENDER_NAME),
                "app_url": os.environ.get("EMAIL_APP_URL", "https://decamark.vercel.app"),
                # Configuring the provider is sufficient; retain an explicit operator opt-out.
                "enabled": os.environ.get("EMAIL_ENABLED", bool(api_key and sender_email)),
                "sandbox": os.environ.get("EMAIL_SANDBOX", "false"),
            }
        )
