"use strict";
const { send } = require("../_lib/http");
const finance = require("../_lib/finance");
module.exports = async (req,res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16 || req.headers.authorization !== "Bearer "+secret)
    return send(res,401,{error:"Non autorisé."});
  if (!require("../_lib/direction").configured()) return send(res,200,{skipped:true});
  try {
    const result = await finance.sync();
    send(res,Object.values(result).every(x=>["ok","absent"].includes(x)) ? 200 : 502,result);
  } catch { send(res,503,{error:"Synchronisation impossible."}); }
};
