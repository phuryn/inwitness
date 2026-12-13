const ipv4Octet = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;

export const webLink = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:(?:https?|ftp):[^\s<>]+|[a-z][a-z\d+.-]*:\/\/[^\s<>]+|www\.[\p{L}\p{N}-]+|`
  + String.raw`(?:(?:[\p{L}\p{N}-]+\.)+(?:[\p{L}]{2,63}|xn--[a-z\d-]{1,59})|(?:${ipv4Octet}\.){3}${ipv4Octet})(?:[/?#]|:\d+(?![\p{L}\p{N}_])))`,
  "iu",
);
