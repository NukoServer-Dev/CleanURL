import {
  AttachmentBuilder,
  AttachmentFlags,
  ChannelType,
  type Client,
  type Message,
} from "discord.js";
import { countParams, paramData, reloadParams } from "./url";
import { exec } from "child_process";
import { db } from "./prisma/db";

type ParamRule = {
  type?: "black" | "white";
  items: string[];
};

function filterParams(params: URLSearchParams, rule: ParamRule): boolean {
  let changed = false;
  if (rule.type === "white") {
    for (const key of [...params.keys()]) {
      if (!rule.items.includes(key)) {
        params.delete(key);
        changed = true;
      }
    }
  } else {
    for (const item of rule.items) {
      if (params.has(item)) {
        params.delete(item);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * 本文中のURLに付随する末尾の句読点を取り除く。
 */
function trimTrailingPunctuation(url: string): string {
  let end = url.length;

  while (end > 0) {
    const char = url.charAt(end - 1);

    if (!")]}>.,;:!?\"'".includes(char)) {
      break;
    }

    if (char === ")") {
      const segment = url.slice(0, end);
      const open = (segment.match(/\(/g) ?? []).length;
      const close = (segment.match(/\)/g) ?? []).length;
      if (close <= open) {
        break;
      }
    }

    end--;
  }

  return url.slice(0, end);
}

async function sendCleanedMessage(
  message: Message,
  content: string,
): Promise<void> {
  const webhooks = await message.channel.fetchWebhooks();
  let webhook = webhooks.find((wh) => wh.name === "CleanURL");

  if (!webhook) {
    webhook = await message.channel.createWebhook({
      name: "CleanURL",
    });
  }

  if (message.attachments.size > 0) {
    const files = message.attachments.filter((attachment) => {
      const flags = attachment.flags;

      const isExplicit = flags?.has(
        AttachmentFlags.ContainsExplicitContent
      ) ?? false;

      const isGore = flags?.has(
        AttachmentFlags.ContainsGoreContent
      ) ?? false;

      const isSelfHarm = flags?.has(
        AttachmentFlags.ContainsSelfHarmContent
      ) ?? false;

      if (!isExplicit && !isGore && !isSelfHarm) {
        return true;
      }

      return false;
    }).map((attachment) => {
      const file = new AttachmentBuilder(attachment.url, { name: attachment.name });
      return attachment.spoiler ? file.setSpoiler() : file;
    });

    if (files) {
      await webhook.send({
        content,
        username: message.author.displayName,
        avatarURL: message.author.displayAvatarURL(),
        allowedMentions: { parse: [] },
        files: files
      });
      await message.delete();
      return;
    }
  }

  await webhook.send({
    content,
    username: message.author.displayName,
    avatarURL: message.author.displayAvatarURL(),
    allowedMentions: { parse: [] },
  });

  await message.delete();
}

export async function registerCleanMessage(client: Client) {
  client.on("messageCreate", async (message) => {
    if (message.author.bot) return;
    if (!message.guild) return;
    if (
      message.channel.type !== ChannelType.GuildText &&
      message.channel.type !== ChannelType.GuildAnnouncement &&
      message.channel.type !== ChannelType.GuildVoice &&
      message.channel.type !== ChannelType.GuildStageVoice &&
      message.channel.type !== ChannelType.PublicThread &&
      message.channel.type !== ChannelType.PrivateThread
    ) {
      return;
    }

    try {
      if (process.env.DISCORD_OWNER_ID === message.author.id) {
        if (message.content.startsWith("cu!")) {
          const cmdName = message.content.split("cu!")[1];
          if (cmdName === "param") {
            await reloadParams();
            await message.reply("パラメータデータをアップデートしました。");
            return;
          } else if (cmdName === "count") {
            const countParam = countParams();
            await message.reply(`パラメータデータ: ${countParam}個`);
            return;
          } else if (cmdName === "pull") {
            exec("git pull", (error, stdout, stderr) => {
              if (error) {
                console.error(error);
                message.reply("アップデートに失敗しました。");
                return;
              }
              message.reply("アップデートしました。");
            });
            return;
          }
        }
      }

      const urls = message.content.match(/https?:\/\/[^\s]+/g);
      if (!urls) return;

      let messageContent = message.content;
      const isFxTwitterEnabled = await db.orm.public.FXTwitter.first({
        guildid: String(message.guild.id),
      });

      for (const rawUrl of urls) {
        const url = trimTrailingPunctuation(rawUrl);

        let urlobj: URL;
        try {
          urlobj = new URL(url);
        } catch {
          continue;
        }

        let hostChanged = false;
        if (isFxTwitterEnabled) {
          if (
            urlobj.hostname === "x.com" || 
            urlobj.hostname === "twitter.com" || 
            urlobj.hostname == "www.twitter.com" || 
            urlobj.hostname == "mobile.twitter.com" ||
            urlobj.hostname == "www.x.com") {
            urlobj.hostname = "fxtwitter.com"
            hostChanged = true;
          }
        }

        const params = new URLSearchParams(urlobj.searchParams);
        const hostParam = paramData.get(urlobj.hostname) as
          ParamRule | undefined;

        let paramsChanged = false;
        if (hostParam) {
          paramsChanged = filterParams(params, hostParam);
        } else {
          const more = paramData.get("more") as ParamRule | undefined;
          if (!more) {
            console.log("パラメータデータが読み込まれていません。");
            return;
          }
          paramsChanged = filterParams(params, more);
        }

        if (paramsChanged) {
          urlobj.search = params.toString();
        }

        if (paramsChanged || hostChanged) {
          messageContent = messageContent.replaceAll(url, urlobj.toString());
        }
      }

      if (messageContent !== message.content) {
        await sendCleanedMessage(message, messageContent);
      }
    } catch (e) {
      console.error(e);
    }
  });
}
