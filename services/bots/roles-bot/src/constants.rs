pub const HELP_MESSAGE_EN: &str =
"#### Gangio RoleBot

The bot needs `AssignRoles` and `React` permissions.
The bot can only assign roles lower than its highest role.

Commands:
%BOT_MENTION% help
%BOT_MENTION% autorole
%BOT_MENTION% colour
%BOT_MENTION% lang

Create a reaction message:
Send a message starting with %BOT_MENTION% and include one or more {ROLE:RoleName}.

Example:
%BOT_MENTION% Choose your language: {ROLE:English} {ROLE:Turkish}

Then react to the setup message with the emojis you want and finally react with the checkmark (✅).";

pub const HELP_MESSAGE_TR: &str =
"Gangio RoleBot

Botun `AssignRoles` ve `React` izinlerine ihtiyacı var.
Bot sadece kendi en yüksek rolünden daha düşük rolleri verebilir.

Komutlar:
%BOT_MENTION% help
%BOT_MENTION% autorole
%BOT_MENTION% colour
%BOT_MENTION% lang

Reaksiyon rol mesajı oluşturma:
%BOT_MENTION% ile başlayan bir mesaj gönder ve bir veya daha fazla {ROLE:RolAdi} ekle.

Örnek:
%BOT_MENTION% Dilini seç: {ROLE:English} {ROLE:Turkish}

Sonra kurulum mesajına istediğin emojilerle tepki ver ve en son onay için ✅ ile tepki ver.";

pub const HELP_COLOUR_MESSAGE_EN: &str =
"Set or clear a role's colour.
Usage:
%BOT_MENTION% colour `ROLE NAME or ID` `COLOUR`

COLOUR can be by name (`red`) or hex (`#C10417`).
Use 2 or more colours for gradients.

Custom CSS colours can also be used:
`linear-gradient(30deg, purple, orange)`";

pub const HELP_COLOUR_MESSAGE_TR: &str =
"Bir rolün rengini ayarla veya temizle.
Kullanım:
%BOT_MENTION% colour `ROL ADI veya ID` `RENK`

RENK isim (`red`) veya hex (`#C10417`) olabilir.
Gradient için 2 veya daha fazla renk kullan.

Özel CSS renkleri de kullanılabilir:
`linear-gradient(30deg, purple, orange)`";

pub const HELP_AUTOROLE_MESSAGE_EN: &str =
"Set or clear AutoRole for this server.
Usage:
%BOT_MENTION% autorole `ROLE NAME or ID`
%BOT_MENTION% autorole clear";

pub const HELP_AUTOROLE_MESSAGE_TR: &str =
"Bu sunucu için AutoRole ayarla veya temizle.
Kullanım:
%BOT_MENTION% autorole `ROL ADI veya ID`
%BOT_MENTION% autorole clear";

pub const HELP_LANG_MESSAGE_EN: &str =
"Set the bot language for this server.
Usage:
%BOT_MENTION% lang en
%BOT_MENTION% lang tr";

pub const HELP_LANG_MESSAGE_TR: &str =
"Bu sunucu için bot dilini ayarla.
Kullanım:
%BOT_MENTION% lang en
%BOT_MENTION% lang tr";

pub fn normalise_language(input: &str) -> Option<&'static str> {
    match input.trim().to_lowercase().as_str() {
        "en" | "eng" | "english" => Some("en"),
        "tr" | "tur" | "turkish" | "türkçe" | "turkce" => Some("tr"),
        _ => None,
    }
}

pub fn help_message(lang: &str) -> &'static str {
    match lang {
        "tr" => HELP_MESSAGE_TR,
        _ => HELP_MESSAGE_EN,
    }
}

pub fn help_colour_message(lang: &str) -> &'static str {
    match lang {
        "tr" => HELP_COLOUR_MESSAGE_TR,
        _ => HELP_COLOUR_MESSAGE_EN,
    }
}

pub fn help_autorole_message(lang: &str) -> &'static str {
    match lang {
        "tr" => HELP_AUTOROLE_MESSAGE_TR,
        _ => HELP_AUTOROLE_MESSAGE_EN,
    }
}

pub fn help_lang_message(lang: &str) -> &'static str {
    match lang {
        "tr" => HELP_LANG_MESSAGE_TR,
        _ => HELP_LANG_MESSAGE_EN,
    }
}
