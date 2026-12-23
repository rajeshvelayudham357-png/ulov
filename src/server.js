import http from "http";
import {
  markCallGameSessionEnded,
  recordCallGameEvent,
} from "./services/callGameTracking.service.js";

import { Server } from "socket.io";

import app from "./app.js";
import {
CallHistory,
User
} from "./models/index.js";
import {
initNotificationPush,
notifyIncomingCall
} from "./services/notificationPush.service.js";
import {
routeIncomingCallToCreator,
logCallDeliveryEvent,
} from "./services/callDelivery.service.js";
import {
startBroadcastScheduleWorker
} from "./services/broadcastSchedule.service.js";
import {
initChatRealtime
} from "./services/chatRealtime.service.js";
import {
initSupportRealtime
} from "./services/supportRealtime.service.js";
import {
initVoiceRoomRealtime
} from "./services/voiceRoomRealtime.service.js";
import {
registerVoiceRoomSocketHandlers
} from "./services/voiceRoomSocket.handlers.js";
import {
initBattleRealtime
} from "./services/battleRealtime.service.js";
import {
initFemaleScratchRewardRealtime
} from "./services/femaleScratchReward.service.js";
import {
initMaleScratchRewardRealtime
} from "./services/maleScratchReward.service.js";
import {
registerBattleSocketHandlers
} from "./services/battleSocket.handlers.js";
import {
runDatabaseMigrations
} from "./services/databaseMigration.service.js";
import {
purgeOldChatMessages
} from "./controllers/chat.controller.js";
import {
findActiveCallByPair,
findActiveCallForReceiver,
isReceiverBusyWithOther,
cleanupStaleActiveCalls,
closeActiveCallsForUser,
completeCallRecord
} from "./services/callState.service.js";
import { markCallAccepted } from "./services/callSettlement.service.js";
import { handleParticipantDisconnect } from "./services/callDisconnect.service.js";
import {
getCallBillingEngine,
initCallBillingEngine
} from "./services/callBillingEngine.service.js";
import { PENDING_INCOMING_CALL_STATUSES } from "./services/callIncomingRecovery.service.js";
import { Op } from "sequelize";
import {
authorizeCallEvent,
createSocketAuthMiddleware,
getSocketActorId,
isSocketAuthenticated,
resolveRegisterUserId
} from "./services/socketAuth.service.js";
import {
recordFemaleOnlineSessionEnd
} from "./services/femaleOnlineTime.service.js";
import { setSocketInstance as setAppSettingsSocketInstance } from "./services/appSettings.service.js";
import { setSocketInstance as setGoogleBillingSocketInstance } from "./services/googleBilling.service.js";
import { setFemaleOfflineSocketInstance } from "./services/femaleOffline.service.js";
import { initSocketPresence } from "./services/socketPresence.service.js";
import {
  setQuickConnectRuntime,
  resolveQuickConnectContext,
  tryAcceptQuickConnectAttempt,
  buildQuickConnectAcceptAck,
  handleQuickConnectCreatorRejected,
  handleQuickConnectAttemptFailure,
  cancelQuickConnectSession,
  handleCreatorDisconnectedDuringQuickConnect,
} from "./services/quickConnect.service.js";
import { CALL_MODES, ATTEMPT_STATUS } from "./constants/quickConnect.js";
import { startQuickConnectWatchdog } from "./services/quickConnectWatchdog.service.js";
import { startFemaleOnlineScheduler } from "./services/femaleOnlineScheduler.service.js";
import { startBattleExpireWatchdog } from "./services/battleExpireWatchdog.service.js";
import { recordCallAttemptedFromNewCallHistory } from "./services/engagementRecord.service.js";
import { evaluateCallAcceptRequest } from "./services/callAccept.service.js";
import { traceCallDelivery } from "./utils/callDeliveryTrace.util.js";




// =====================
// CREATE SERVER
// =====================


const server =
http.createServer(app);




// =====================
// SOCKET INIT
// =====================


export const io =
new Server(
server,
{
 cors:{

  origin:"*",

  methods:[
   "GET",
   "POST"
  ]

 }
}
);




// =====================
// ONLINE USERS
// userId -> socketId
// =====================


const onlineUsers =
new Map();

io.use(
createSocketAuthMiddleware()
);

// Logs and drops call events whose sender is not the expected participant.
const denyUnauthorizedCallEvent =
async(socket, eventName, data, role)=>{
const decision =
await authorizeCallEvent({
socket,
data,
role
});

if(!decision.allowed){
console.log(
"SOCKET CALL EVENT DENIED",
{
event:eventName,
reason:decision.reason,
socketUser:decision.actorId,
callerId:data?.callerId ?? null,
receiverId:data?.receiverId ?? null,
callId:data?.callId ?? null
}
);
}

return !decision.allowed;
};

const logCreatorCallDeliveryEvent =
async(data,event)=>{
try{

const callId =
data?.callId ?
String(data.callId)
:
null;

const creatorId =
data?.receiverId ?
Number(data.receiverId)
:
null;

if(
!callId ||
!creatorId
){
return;
}

await logCallDeliveryEvent({
callId,
callerId:
data?.callerId ??
null,
creatorId,
event,
metadata:{
source:"socket"
}
});

}catch(error){

console.log(
"CALL DELIVERY LOG ERROR",
error?.message ||
error
);

}
};

initNotificationPush(
io,
onlineUsers
);

initSocketPresence(onlineUsers);

initCallBillingEngine({
io,
onlineUsers
});

setFemaleOfflineSocketInstance(
io,
onlineUsers
);

initChatRealtime(
io,
onlineUsers
);

initSupportRealtime(
io,
onlineUsers
);

initVoiceRoomRealtime(
io,
onlineUsers
);

initBattleRealtime(
io,
onlineUsers
);

initFemaleScratchRewardRealtime(
io,
onlineUsers
);

initMaleScratchRewardRealtime(
io,
onlineUsers
);

setAppSettingsSocketInstance(io);
setGoogleBillingSocketInstance(io);
setQuickConnectRuntime({ io, onlineUsers });

const startChatRetention =
async()=>{

try{
await purgeOldChatMessages();
}catch(error){
console.log(
"CHAT PURGE ERROR",
error.message
);
}

setInterval(
()=>{
purgeOldChatMessages().catch(
error=>{
console.log(
"CHAT PURGE ERROR",
error.message
);
}
);
},
6 *
60 *
60 *
1000
);
};

const startServer =
async()=>{

try{

console.log("Running database migrations...");
await runDatabaseMigrations();
console.log("Database migrations completed");

console.log("Starting HTTP server...");

server.listen(
3001,
"0.0.0.0",
()=>{
console.log(
"Server running on http://0.0.0.0:3001"
);
}
);

startChatRetention();
startBroadcastScheduleWorker();
startQuickConnectWatchdog();
startFemaleOnlineScheduler();
startBattleExpireWatchdog();

}catch(error){

console.error(
"SERVER START FAILED",
error
);

process.exit(1);

}

};

startServer();

const upsertLiveCall =
async (
data,
status = "live"
)=>{

if(
!data?.callerId ||
!data?.receiverId
){

return null;

}

const activeCall =
await findActiveCallByPair(
data.callerId,
data.receiverId
);

if(
activeCall
){

await activeCall.update({
type:data.type || activeCall.type || "video",
status
});

return activeCall;

}

const createdCall =
await CallHistory.create({
callerId:data.callerId,
receiverId:data.receiverId,
type:data.type || "video",
duration:0,
coinsSpent:0,
status
});

recordCallAttemptedFromNewCallHistory(createdCall);

return createdCall;

};

const updateActiveCallStatus =
async (
data,
status
)=>{

if(
!data?.callerId ||
!data?.receiverId
){

return;

}

const activeCall =
await findActiveCallByPair(
data.callerId,
data.receiverId
);

if(
activeCall
){

await activeCall.update({
status
});

}

};






io.on(
"connection",
(socket)=>{



console.log(
"SOCKET CONNECTED",
socket.id
);







// =====================
// USER ONLINE REGISTER
// =====================


socket.on(
"register-user",
(data)=>{


const userId =
resolveRegisterUserId(
socket,
data?.userId
);

if(!userId){
return;
}

if(
isSocketAuthenticated(socket) &&
data?.userId != null &&
String(data.userId) !== userId
){
console.log(
"SOCKET REGISTER MISMATCH IGNORED",
{ socketUser:userId, claimed:String(data.userId) }
);
}

socket.data.registeredUserId = userId;

onlineUsers.set(
userId,
socket.id
);



console.log(
"USER ONLINE:",
userId
);



console.log(
"ONLINE USERS:",
onlineUsers
);



});









// =====================
// STATUS CHANGE RELAY
// =====================


socket.on(
"user-status-changed",
(data)=>{

socket.broadcast.emit(
"user-status-changed",
data
);

});




// =====================
// CALL GIFT RELAY
// =====================


socket.on(
"call-gift-sent",
(data)=>{

const receiverId =
String(
data?.receiverId || ""
);

if(!receiverId){
return;
}

const receiverSocketId =
onlineUsers.get(
receiverId
);

if(receiverSocketId){
io.to(
receiverSocketId
).emit(
"call-gift-received",
data
);
}

});


// =====================
// CALL GAME RELAY (AUDIO + VIDEO)
// =====================


socket.on(
"call-game-event",
(data)=>{

const toUserId =
String(
data?.toUserId || ""
);

if(!toUserId){
return;
}

const effectiveFromUserId =
isSocketAuthenticated(socket)
?
String(getSocketActorId(socket))
:
String(data?.fromUserId || "");

void recordCallGameEvent({
  fromUserId: effectiveFromUserId,
  toUserId,
  callSessionId: data?.callSessionId ?? null,
  payload: data?.payload ?? null,
}).catch((err) => {
  console.log("CALL GAME TRACK ERROR", err?.message);
});

const targetSocketId =
onlineUsers.get(
toUserId
);

if(targetSocketId){
io.to(
targetSocketId
).emit(
"call-game-event",
{
fromUserId:effectiveFromUserId,
toUserId,
callSessionId:data?.callSessionId ?? null,
payload:data?.payload ?? null
}
);
}

});




// =====================
// CALL USER
// MALE -> FEMALE
// =====================


socket.on(
"call-user",
async(data)=>{



console.log(
"CALL REQUEST:",
data
);

if(
await denyUnauthorizedCallEvent(
socket,
"call-user",
data,
"caller"
)
){
return;
}

try{

const callerId =
data?.callerId;

const receiverId =
data?.receiverId;

const traceCallId =
data?.callId ?
String(data.callId)
:
null;

traceCallDelivery({
stage:"CALL_USER_RECEIVED",
callId:traceCallId,
callSessionId:traceCallId,
senderId:callerId != null ? String(callerId) : null,
receiverId:receiverId != null ? String(receiverId) : null,
});

if(
!callerId ||
!receiverId
){
return;
}

const receiverUser =
await User.findByPk(
receiverId,
{
attributes:["id","online","gender"]
}
);

const receiverOnline =
Boolean(receiverUser?.online);

traceCallDelivery({
stage:"RECEIVER_ONLINE_CHECK",
callId:traceCallId,
receiverId:String(receiverId),
receiverOnline,
});

if(
!receiverUser ||
!receiverOnline
){
traceCallDelivery({
stage:"RECEIVER_OFFLINE",
callId:traceCallId,
receiverId:String(receiverId),
});

const callerSocket =
onlineUsers.get(
String(callerId)
);

if(callerSocket){
 io.to(callerSocket).emit(
 "user-offline",
 {
  receiverId,
  callerId
 }
 );
}

return;
}

const receiverBusy =
await isReceiverBusyWithOther(
receiverId,
callerId
);

traceCallDelivery({
stage:"RECEIVER_BUSY_CHECK",
callId:traceCallId,
receiverId:String(receiverId),
busy:Boolean(receiverBusy),
});

if(receiverBusy){

const callerSocket =
onlineUsers.get(
String(callerId)
);

if(callerSocket){
 io.to(callerSocket).emit(
 "user-busy",
 {
  receiverId,
  callerId
 }
 );
}

return;

}

traceCallDelivery({
stage:"LIVE_CALL_UPSERT_START",
callId:traceCallId,
receiverId:String(receiverId),
});

try{
await upsertLiveCall(
data,
"live"
);
}catch(upsertError){
traceCallDelivery({
stage:"LIVE_CALL_UPSERT_ERROR",
callId:traceCallId,
receiverId:String(receiverId),
errorName:upsertError?.name || "Error",
errorMessage:String(upsertError?.message || upsertError),
});
throw upsertError;
}

traceCallDelivery({
stage:"LIVE_CALL_UPSERT_SUCCESS",
callId:traceCallId,
receiverId:String(receiverId),
});

const receiverSocket =
onlineUsers.get(
String(
data.receiverId
)
);

console.log(
"RECEIVER SOCKET:",
receiverSocket
);

await routeIncomingCallToCreator({
io,
onlineUsers,
data:{
...data,
callId:
data.callId ?
String(data.callId)
:
undefined
},
creatorOnlineInDb:
Boolean(receiverUser?.online)
});

}catch(error){

console.log(
"LIVE CALL CREATE ERROR",
error.message
);

}


});









// =====================
// ACCEPT CALL
// FEMALE -> MALE
// =====================


socket.on(
"accept-call",
async(data, ack)=>{

console.log(
"CALL ACCEPTED",
data
);

const respondAccept =
typeof ack === "function"
?
(payload)=>ack(payload)
:
null;

if(
await denyUnauthorizedCallEvent(
socket,
"accept-call",
data,
"receiver"
)
){
if(respondAccept){
respondAccept({
accepted:false,
reason:"forbidden",
mode:data?.mode || CALL_MODES.DIRECT,
});
}
return;
}

try{

const decision =
await evaluateCallAcceptRequest(data);

if(
!decision.accepted
){

if(respondAccept){
respondAccept(decision);
}

if(
decision.reason === "busy" &&
data?.callerId
){
const callerSocket =
onlineUsers.get(
String(data.callerId)
);

if(callerSocket){
io.to(callerSocket).emit(
"call-rejected",
data
);
}
}

if(
decision.reason === "insufficient_balance" &&
decision.mode !== CALL_MODES.QUICK_CONNECT &&
data?.callerId &&
data?.receiverId
){
const unaffordableCall =
await findActiveCallByPair(
data.callerId,
data.receiverId
);

if(unaffordableCall){
await CallHistory.update(
{
status:"cancelled",
endReason:"insufficient_balance"
},
{
where:{
id:unaffordableCall.id,
status:{
[Op.in]:PENDING_INCOMING_CALL_STATUSES
}
}
}
);
}

const callerSocket =
onlineUsers.get(
String(data.callerId)
);

if(callerSocket){
io.to(callerSocket).emit(
"call-rejected",
{
...data,
reason:"insufficient_balance"
}
);
}
}

console.log(
"CALL ACCEPT BLOCKED",
decision.reason || "rejected"
);

return;
}

const acceptedCall =
await upsertLiveCall(
data,
"accepted"
);

if(acceptedCall){
await markCallAccepted(acceptedCall.id);
}

// Server-billed calls take their first interval at accept.
void getCallBillingEngine()?.refresh();

await logCreatorCallDeliveryEvent(
data,
"ACCEPTED"
);

if(respondAccept){
respondAccept(decision);
}

const callerSocket =
onlineUsers.get(
String(
data.callerId
)
);

if(
callerSocket
){
io.to(
callerSocket
)
.emit(
"call-accepted",
data
);
}

const receiverSocket =
onlineUsers.get(
String(
data?.receiverId
)
);

if(
receiverSocket
){
io.to(
receiverSocket
)
.emit(
"call-accepted",
data
);
}

}catch(error){

console.log(
"LIVE CALL ACCEPT ERROR",
error.message
);

if(respondAccept){
respondAccept({
accepted:false,
reason:"unavailable",
mode:data?.mode || CALL_MODES.DIRECT,
});
}

}



});










// =====================
// REJECT CALL
// =====================


socket.on(
"reject-call",
async(data)=>{



console.log(
"CALL REJECTED",
data
);

if(
await denyUnauthorizedCallEvent(
socket,
"reject-call",
data,
"receiver"
)
){
return;
}

await logCreatorCallDeliveryEvent(
data,
"REJECTED"
);

try{

const quickConnectContext =
await resolveQuickConnectContext({
callId:data?.callId,
attemptId:data?.attemptId,
sessionId:data?.sessionId,
});

if(
quickConnectContext.mode === CALL_MODES.QUICK_CONNECT &&
quickConnectContext.attempt
){
await handleQuickConnectCreatorRejected({
attemptId:quickConnectContext.attempt.id,
});

return;
}

await updateActiveCallStatus(
data,
"rejected"
);

}catch(error){

console.log(
"LIVE CALL REJECT ERROR",
error.message
);

}



const callerSocket =
onlineUsers.get(
String(
data.callerId
)
);



if(
callerSocket
){


io.to(
callerSocket
)
.emit(
"call-rejected"
);


}



});










// =====================
// CANCEL CALL
// =====================


socket.on(
"cancel-call",
async(data)=>{

console.log(
"CALL CANCELLED",
data
);

if(
await denyUnauthorizedCallEvent(
socket,
"cancel-call",
data,
"caller"
)
){
return;
}

try{

if(data?.sessionId){

const cancelResult =
await cancelQuickConnectSession({
sessionId:data.sessionId,
callerId:data.callerId,
});

if(cancelResult.cancelled){
return;
}

}

await updateActiveCallStatus(
data,
"cancelled"
);

}catch(error){

console.log(
"LIVE CALL CANCEL ERROR",
error.message
);

}

const receiverSocket =
onlineUsers.get(
String(
data?.receiverId
)
);

if(receiverSocket){

io.to(
receiverSocket
).emit(
"call-cancelled",
data
);

}

});




// =====================
// CALL FACE STATUS
// FEMALE -> MALE (video billing gate)
// =====================


socket.on(
"call-face-status",
(data)=>{

const toUserId =
data?.toUserId;

if(!toUserId){
return;
}

getCallBillingEngine()?.recordFaceStatus({
creatorId:getSocketActorId(socket) ?? data?.fromUserId,
callerId:toUserId,
faceDetected:Boolean(data?.faceDetected)
});

const targetSocket =
onlineUsers.get(
String(toUserId)
);

if(!targetSocket){
return;
}

io.to(
targetSocket
).emit(
"call-face-status",
{
 fromUserId:
 isSocketAuthenticated(socket)
 ?
 getSocketActorId(socket)
 :
 data?.fromUserId,
 toUserId,
 callSessionId:data?.callSessionId,
 faceDetected:Boolean(
 data?.faceDetected
 )
}
);

});




// =====================
// CALL HEARTBEAT
// Server-billed calls end when a participant stops sending these.
// =====================


socket.on(
"call-heartbeat",
(data)=>{
getCallBillingEngine()?.recordHeartbeat({
callId:data?.callId,
userId:getSocketActorId(socket)
});
});




// =====================
// CALL FACE RESTRICT
// MALE -> FEMALE (toggle face countdown)
// =====================


socket.on(
"call-face-restrict",
(data)=>{

const toUserId =
data?.toUserId;

if(!toUserId){
return;
}

getCallBillingEngine()?.recordFaceRestrict({
callerId:getSocketActorId(socket) ?? data?.fromUserId,
creatorId:toUserId,
restrictEnabled:Boolean(data?.restrictEnabled)
});

const targetSocket =
onlineUsers.get(
String(toUserId)
);

if(!targetSocket){
return;
}

io.to(
targetSocket
).emit(
"call-face-restrict",
{
 fromUserId:
 isSocketAuthenticated(socket)
 ?
 getSocketActorId(socket)
 :
 data?.fromUserId,
 toUserId,
 callSessionId:data?.callSessionId,
 restrictEnabled:Boolean(
 data?.restrictEnabled
 )
}
);

});




// =====================
// MISSED CALL
// =====================


socket.on(
"missed-call",
async(data)=>{



console.log(
"MISSED CALL",
data
);

if(
await denyUnauthorizedCallEvent(
socket,
"missed-call",
data,
"participant"
)
){
return;
}

await logCreatorCallDeliveryEvent(
data,
"MISSED"
);

try{

const quickConnectContext =
await resolveQuickConnectContext({
callId:data?.callId,
attemptId:data?.attemptId,
sessionId:data?.sessionId,
});

if(
quickConnectContext.mode === CALL_MODES.QUICK_CONNECT &&
quickConnectContext.attempt
){
await handleQuickConnectAttemptFailure({
attemptId:quickConnectContext.attempt.id,
terminalStatus:ATTEMPT_STATUS.MISSED,
failureReason:"client_missed",
});

return;
}

await updateActiveCallStatus(
data,
"missed"
);

}catch(error){

console.log(
"LIVE CALL MISSED ERROR",
error.message
);

}




const callerSocket =
onlineUsers.get(
String(
data.callerId
)
);




if(
callerSocket
){



io.to(
callerSocket
)
.emit(
"call-missed"
);



}



});










// =====================
// END CALL (CLIENT)
// =====================


socket.on(
"end-call",
async(data)=>{

try{

const callerId =
data?.callerId;

const receiverId =
data?.receiverId;

if(
!callerId ||
!receiverId
){
return;
}

if(
await denyUnauthorizedCallEvent(
socket,
"end-call",
data,
"participant"
)
){
return;
}

const duration =
Math.max(
0,
Number(data?.duration ?? 0)
);

void markCallGameSessionEnded({
  callerId,
  receiverId,
  callSessionId: data?.callHistoryId ?? data?.callId ?? null,
}).catch(() => {});

const connectedCall =
await findActiveCallByPair(
callerId,
receiverId
);

// Settlement uses the server's accepted/ended times and collected coins;
// the socket's duration is only a capped fallback for older calls.
if(
duration > 0 ||
connectedCall?.acceptedAt
){
await completeCallRecord({
callerId,
receiverId,
type:data?.type,
duration,
callHistoryId:data?.callHistoryId ?? data?.callId,
endReason:"socket_end"
});
return;
}

await updateActiveCallStatus(
data,
"completed"
);

const activeCall =
await findActiveCallByPair(
callerId,
receiverId
);

if(
activeCall &&
Number(activeCall.duration) <= 0
){
await activeCall.update({
duration:0,
coinsSpent:0
});
}

}catch(error){

console.log(
"END CALL SOCKET ERROR",
error.message
);

}

});


// =====================
// SUPPORT TICKET ROOMS
// =====================

socket.on(
"join-support-ticket",
(data)=>{
const ticketId =
Number(data?.ticketId);

if(!ticketId){
return;
}

socket.join(
`support-ticket-${ticketId}`
);
}
);

socket.on(
"join-support-admin",
()=>{
socket.join("support-admin");
}
);

socket.on(
"leave-support-ticket",
(data)=>{
const ticketId =
Number(data?.ticketId);

if(!ticketId){
return;
}

socket.leave(
`support-ticket-${ticketId}`
);
}
);

registerVoiceRoomSocketHandlers(
io,
socket,
onlineUsers
);

registerBattleSocketHandlers(
io,
socket,
onlineUsers
);

// =====================
// DISCONNECT
// =====================


socket.on(
"disconnect",
async()=>{



let removedUser=null;




for(
const [
userId,
socketId
]
of onlineUsers.entries()
){



if(
socketId === socket.id
){



removedUser =
userId;



onlineUsers.delete(
userId
);



break;



}



}





console.log(
"SOCKET DISCONNECTED",
socket.id
);



if(
removedUser
){


console.log(
"USER OFFLINE:",
removedUser
);

try{
const user =
await User.findByPk(
removedUser
);

if(
user &&
Boolean(user.online)
){
const isFemaleCreator =
String(user.gender || "")
.toLowerCase() === "female";

if(isFemaleCreator){
await handleCreatorDisconnectedDuringQuickConnect(
removedUser
).catch((error)=>{
console.log(
"QUICK CONNECT CREATOR DISCONNECT ERROR",
error.message
);
});

// Female creators stay available until they manually turn offline.
// App kill / socket drop only removes live socket; push delivers calls.
await recordFemaleOnlineSessionEnd(
removedUser
);

handleParticipantDisconnect({
userId:removedUser,
onlineUsers
}).catch((error)=>{
console.log(
"DISCONNECT CALL CLEANUP ERROR",
removedUser,
error.message
);
});

console.log(
"FEMALE SOCKET DISCONNECTED - STAYING ONLINE:",
removedUser
);
}else{
await user.update({
online:false
});

handleParticipantDisconnect({
userId:removedUser,
onlineUsers
}).catch((error)=>{
console.log(
"DISCONNECT CALL CLEANUP ERROR",
removedUser,
error.message
);
});

io.emit(
"user-status-changed",
{
userId:String(removedUser),
status:"offline",
online:false
}
);

console.log(
"USER MARKED OFFLINE IN DB:",
removedUser
);
}
}
}catch(error){
console.log(
"DISCONNECT OFFLINE UPDATE ERROR",
error.message
);
}


}




console.log(
"ONLINE USERS:",
onlineUsers
);



});






});







