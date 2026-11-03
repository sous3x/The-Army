require('dotenv').config();
const { Client, GatewayIntentBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const express = require('express');
const cron = require('node-cron');

// 1. Petit serveur web (pour garder le bot actif)
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send('Le bot The Army est bien en ligne !');
});

app.listen(PORT, () => {
  console.log(`Serveur web express démarré sur le port ${PORT}`);
});

// 2. Configuration du bot Discord et de ses intents
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

// Mets ton vrai token secret ici
const TOKEN = process.env.TOKEN;
// Mets ici l'ID du salon textuel sur ton serveur pour les logs
const SALON_LOGS_ID = '1567265471911297175'; 
// Mets ici l'ID de ton serveur Discord
const ID_SERVEUR = '1531629081999708160';

client.once('ready', () => {
  console.log(`✅ Le bot ${client.user.tag} est connecté et prêt à l'action !`);

  // 3. Planification du rappel automatique (Tous les lundis à 08:00 du matin)
  cron.schedule('0 8 * * 1', async () => {
    console.log("⏰ C'est lundi ! Envoi des rappels en messages privés...");

    try {
      const guild = client.guilds.cache.get(ID_SERVEUR);
      if (!guild) return;

      await guild.members.fetch();
      const rolePlanning = guild.roles.cache.find(r => r.name === 'Planning');

      if (!rolePlanning) {
        console.log("⚠️ Le rôle 'Planning' est introuvable sur le serveur !");
        return;
      }

      let successCount = 0;
      let failedMembers = [];

      const row = new ActionRowBuilder()
        .addComponents(
          new ButtonBuilder()
            .setCustomId('planning_fait')
            .setLabel('✅ C\'est fait !')
            .setStyle(ButtonStyle.Success)
        );

      for (const [id, member] of rolePlanning.members) {
        if (member.user.bot) continue;
        try {
          await member.send({
            content: `🪖 **Salut <@${member.id}> ! C'est lundi, pense à mettre à jour ton planning pour la semaine !**`,
            components: [row]
          });
          successCount++;
        } catch (err) {
          console.log(`❌ Impossible d'envoyer un MP à ${member.user.tag}`);
          failedMembers.push(member.user.tag);
        }
      }

      const logChannel = guild.channels.cache.get(SALON_LOGS_ID);
      if (logChannel) {
        let rapport = `📊 **Rapport automatique du Planning (Lundi)**\n` +
                      `✅ Rappels envoyés avec succès : **${successCount}** membres.\n`;
        if (failedMembers.length > 0) {
          rapport += `⚠️ Échecs d'envoi (MP fermés) : ${failedMembers.join(', ')}`;
        }
        logChannel.send(rapport);
      }

    } catch (error) {
      console.error("Erreur lors de l'envoi des rappels :", error);
    }
  });
});

// 4. Gestion des interactions (Quand un membre clique sur le bouton)
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton()) return;

  if (interaction.customId === 'planning_fait') {
    await interaction.update({ 
      content: `🪖 **Salut <@${interaction.user.id}> ! C'est lundi, pense à mettre à jour ton planning pour la semaine !**\n\n*✅ Validé avec succès !*`, 
      components: [] 
    });

    try {
      const guild = client.guilds.cache.get(ID_SERVEUR);
      if (guild) {
        const logChannel = guild.channels.cache.get(SALON_LOGS_ID);
        if (logChannel) {
          logChannel.send(`✅ **${interaction.user.tag}** (<@${interaction.user.id}>) a cliqué sur le bouton : **Planning mis à jour !**`);
        }
      }
    } catch (err) {
      console.error("Erreur lors de l'envoi du log de validation :", err);
    }
  }
});

// 5. Gestion des messages (Commandes !ping, !test-rappel et !rappel)
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  if (message.content === '!ping') {
    message.reply('Pong ! Le bot The Army est opérationnel 🪖');
  }

  // Commande de test : envoie le message UNIQUEMENT à toi (l'auteur de la commande)
  if (message.content === '!test-rappel') {
    message.channel.send('⏳ Test en cours : Envoi du message de test en MP...');
    
    try {
      const row = new ActionRowBuilder()
        .addComponents(
          new ButtonBuilder()
            .setCustomId('planning_fait')
            .setLabel('✅ C\'est fait !')
            .setStyle(ButtonStyle.Success)
        );

      // Envoi direct à la personne qui tape la commande
      await message.author.send({
        content: `🪖 **[TEST] Salut <@${message.author.id}> ! C'est un test : pense à mettre à jour ton planning pour la semaine !**`,
        components: [row]
      });

      message.reply(`✅ Test réussi ! Le message de test avec bouton t'a été envoyé en MP.`);

    } catch (error) {
      console.error("Erreur lors du test :", error);
      message.reply("❌ Impossible de t'envoyer un MP. Vérifie que tes messages privés sont ouverts.");
    }
  }

  // Commande officielle : envoie à TOUT LE MONDE ayant le rôle Planning
  if (message.content === '!rappel') {
    message.channel.send('⏳ Envoi des rappels de planning à tout le monde en cours...');
    
    try {
      const guild = message.guild;
      if (!guild) {
        message.reply("⚠️ Cette commande doit être utilisée sur un serveur.");
        return;
      }

      await guild.members.fetch();
      const rolePlanning = guild.roles.cache.find(r => r.name === 'Planning');

      if (!rolePlanning) {
        message.reply("⚠️ Le rôle 'Planning' est introuvable sur ce serveur !");
        return;
      }

      let successCount = 0;
      let failedMembers = [];

      const row = new ActionRowBuilder()
        .addComponents(
          new ButtonBuilder()
            .setCustomId('planning_fait')
            .setLabel('✅ C\'est fait !')
            .setStyle(ButtonStyle.Success)
        );

      for (const [id, member] of rolePlanning.members) {
        if (member.user.bot) continue;
        try {
          await member.send({
            content: `🪖 **Salut <@${member.id}> ! C'est l'heure de mettre à jour ton planning pour la semaine !**`,
            components: [row]
          });
          successCount++;
        } catch (err) {
          console.log(`❌ Impossible d'envoyer un MP à ${member.user.tag}`);
          failedMembers.push(member.user.tag);
        }
      }

      const logChannel = guild.channels.cache.get(SALON_LOGS_ID);
      if (logChannel) {
        let rapport = `📊 **Rapport de rappels manuels du Planning**\n` +
                      `✅ Rappels envoyés avec succès : **${successCount}** membres.\n`;
        if (failedMembers.length > 0) {
          rapport += `⚠️ Échecs d'envoi (MP fermés) : ${failedMembers.join(', ')}`;
        }
        logChannel.send(rapport);
      }

      message.reply(`✅ Rappel officiel envoyé à ${successCount} membres ! Le rapport a été posté dans les logs.`);

    } catch (error) {
      console.error("Erreur lors de l'envoi du rappel :", error);
      message.reply("❌ Une erreur est survenue.");
    }
  }
});

// 6. Connexion finale du bot
client.login(TOKEN);