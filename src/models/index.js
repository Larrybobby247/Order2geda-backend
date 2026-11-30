import mongoose from 'mongoose';
const { Schema, model } = mongoose; const oid = Schema.Types.ObjectId;
const t = { timestamps: true };
export const User = model('User', new Schema({
  fullName:{type:String,required:true}, email:{type:String,required:true,unique:true,lowercase:true},
  phone:String, passwordHash:{type:String,required:true}, profileImage:String,
  role:{type:String,enum:['CUSTOMER','MODERATOR','ADMIN'],default:'CUSTOMER',index:true},
  emailVerified:{type:Boolean,default:false}, accountStatus:{type:String,enum:['ACTIVE','SUSPENDED'],default:'ACTIVE'},
  referralCode:{type:String,unique:true}, referredBy:{type:oid,ref:'User'}, maxActiveRooms:{type:Number,default:5}, verifyTokenHash:String, fcmTokens:[String], location:{state:String,area:String}, passwordChangedAt:Date, deliveryAddress:{recipientName:String,phone:String,line1:String,city:String,state:String,landmark:String}, totpSecret:String, totpEnabled:{type:Boolean,default:false}, resetTokenHash:String, resetExpiresAt:Date,
  notificationPreferences:{type:Object,default:{email:true,push:true,chatEmail:false}}
}, t));
const roomSchema = new Schema({
  name:{type:String,required:true}, description:String, shoppingPlatform:String, category:String, coverImage:String,
  creator:{type:oid,ref:'User',required:true}, visibility:{type:String,enum:['PUBLIC','PRIVATE'],default:'PUBLIC'},
  invitationTokenHash:{type:String,index:true}, invitationExpiresAt:Date,
  targetAmount:{type:Number,required:true}, bufferPercentage:{type:Number,default:5},
  closingThreshold:{type:Number,required:true}, acceptedProductTotal:{type:Number,default:0},
  participants:[{type:oid,ref:'User'}], assignedModerator:{type:oid,ref:'User'}, state:String, area:String, stateKey:{type:String,index:true}, areaKey:String, lockSeq:{type:Number,default:0},
  status:{type:String,enum:['OPEN','CLOSED','PROCESSING','COMPLETED','CANCELLED'],default:'OPEN'}, deadline:Date, closedAt:Date,
  // ---- multi-category upgrade. `status` stays the ORDERING status; communication is tracked separately. Legacy rooms have none of these fields (=> PHYSICAL, no capacity cap, chat open).
  roomType:{type:String,enum:['PHYSICAL','SUBSCRIPTION'],default:'PHYSICAL',index:true},
  catalogCategory:String, catalogProduct:{type:oid,ref:'CatalogProduct'}, catalogPlan:{type:oid,ref:'CatalogPlan'},
  capacity:Number, // creator included; 2-10; undefined on legacy rooms = uncapped
  communicationStatus:{type:String,enum:['OPEN','CLOSED'],default:'OPEN'}, communicationClosedAt:Date,
  delivery:{ method:{type:String,enum:['EQUAL','PROPORTIONAL']}, estimatedFee:Number, confirmedFee:Number, feeStatus:{type:String,enum:['ESTIMATED','CONFIRMED']}, updatedBy:{type:oid,ref:'User'}, updatedAt:Date, verifiedBy:{type:oid,ref:'User'}, verifiedAt:Date, lastShares:Object },
  subscription:{ productName:String, planName:String, categoryName:String, icon:String, billingPeriod:String, durationMonths:Number, sharingNotes:String,
    price:{ currency:String, officialPrice:Number, exchangeRate:Number, convertedKobo:Number, priceVerified:Boolean, capturedAt:Date },
    totalKobo:Number, perMemberKobo:Number, fundingTargetKobo:Number, feeRate:{type:Number,default:0},
    purchaseStatus:{type:String,enum:['AWAITING_FUNDING','FUNDED','PURCHASED','ACTIVATED']}, fundedAt:Date, purchasedAt:Date, activatedAt:Date, confirmedBy:{type:oid,ref:'User'}, note:String }
}, t);
roomSchema.index({roomType:1,status:1,createdAt:-1});
roomSchema.index({visibility:1,status:1,createdAt:-1}); roomSchema.index({visibility:1,status:1,stateKey:1,areaKey:1});
export const Room = model('Room', roomSchema);
export const Product = model('Product', new Schema({
  room:{type:oid,ref:'Room',index:true}, customer:{type:oid,ref:'User',index:true},
  name:{type:String,required:true}, price:{type:Number,required:true,min:1}, quantity:{type:Number,required:true,min:1},
  image:String, productUrl:String, category:String, size:String, colour:String, description:String, instructions:String,
  verificationStatus:{type:String,enum:['PENDING','VERIFIED','FLAGGED','UNAVAILABLE'],default:'PENDING'},
  moderatorNotes:String, status:{type:String,enum:['ACTIVE','CANCELLED'],default:'ACTIVE'}, locked:{type:Boolean,default:false}, order:{type:oid,ref:'Order'}
}, t));
const orderSchema = new Schema({
  orderReference:{type:String,unique:true}, room:{type:oid,ref:'Room',index:true}, customer:{type:oid,ref:'User',index:true},
  products:[{type:oid,ref:'Product'}], productSubtotal:Number, commissionRate:Number, commissionAmount:Number,
  estimatedShipping:{type:Number,default:0}, actualShipping:Number, otherCharges:{type:Number,default:0},
  walletCreditUsed:{type:Number,default:0}, totalAmount:Number, paidAmount:{type:Number,default:0},
  paymentStatus:{type:String,enum:['UNPAID','PAID','FAILED'],default:'UNPAID'},
  orderStatus:{type:String,default:'AWAITING_PAYMENT'}, refundStatus:{type:String,default:'NONE'},
  cancelledAt:Date, cancellationReason:String, flaggedForAdmin:{type:Boolean,default:false}, reservedUntil:Date
}, t);
orderSchema.index({room:1,customer:1,paymentStatus:1});
export const Order = model('Order', orderSchema);
export const BulkOrder = model('BulkOrder', new Schema({
  room:{type:oid,ref:'Room',unique:true}, assignedModerator:{type:oid,ref:'User'}, customerOrders:[{type:oid,ref:'Order'}],
  externalPlatform:String, externalOrderReference:String, totalProductValue:Number, externalShipping:Number,
  bulkOrderStatus:{type:String,default:'PREPARING'}, proofAttachments:[String], placedAt:Date
}, t));
export const Payment = model('Payment', new Schema({
  customer:{type:oid,ref:'User'}, order:{type:oid,ref:'Order',index:true}, provider:{type:String,default:'paystack'},
  providerReference:{type:String,unique:true}, amount:Number, commissionAmount:Number, shippingAmount:Number,
  status:{type:String,enum:['PENDING','SUCCESS','FAILED'],default:'PENDING'}, verifiedAt:Date, kind:{type:String,enum:['PRODUCT','SHIPPING','SUBSCRIPTION'],default:'PRODUCT',index:true}, invoice:{type:oid,ref:'ShippingInvoice'}, flag:String,
  room:{type:oid,ref:'Room',index:true}, contribution:{type:oid,ref:'SubscriptionContribution',index:true}
}, t));
export const Refund = model('Refund', new Schema({
  customer:{type:oid,ref:'User'}, order:{type:oid,ref:'Order',unique:true}, originalPayment:{type:oid,ref:'Payment'},
  requestedAmount:Number, approvedAmount:Number, reason:String, description:String, bankName:String, accountName:String,
  encryptedAccountNumber:String, status:{type:String,enum:['PENDING','APPROVED','REJECTED','PROCESSING','COMPLETED'],default:'PENDING'},
  admin:{type:oid,ref:'User'}, transferReference:String, completedAt:Date
}, t));
export const ModeratorInvitation = model('ModeratorInvitation', new Schema({
  email:String, tokenHash:{type:String,index:true}, expiresAt:Date,
  status:{type:String,enum:['PENDING','ACCEPTED','REVOKED','EXPIRED'],default:'PENDING'}, invitedBy:{type:oid,ref:'User'}, acceptedAt:Date
}, t));
export const ModeratorAssignment = model('ModeratorAssignment', new Schema({
  moderator:{type:oid,ref:'User',index:true}, room:{type:oid,ref:'Room'}, assignedAt:{type:Date,default:Date.now}, releasedAt:Date,
  status:{type:String,enum:['ACTIVE','RELEASED','COMPLETED'],default:'ACTIVE'}, compensationRuleSnapshot:Object
}, t));
const compSchema = new Schema({
  moderator:{type:oid,ref:'User'}, room:{type:oid,ref:'Room'}, compensationType:{type:String,enum:['PERCENTAGE','FIXED']},
  rate:Number, calculationBasis:{type:String,enum:['PRODUCT_VALUE','PAID_ORDER_VALUE','FIXED_PER_ROOM']},
  eligibleAmount:Number, compensationAmount:Number, status:{type:String,enum:['PENDING','APPROVED','PAID','REVERSED'],default:'PENDING'},
  approvedBy:{type:oid,ref:'User'}, payoutReference:String, paidAt:Date
}, t);
compSchema.index({moderator:1,room:1},{unique:true});
export const ModeratorCompensation = model('ModeratorCompensation', compSchema);
const msgSchema = new Schema({
  room:{type:oid,ref:'Room'}, sender:{type:oid,ref:'User'}, content:String,
  messageType:{type:String,enum:['USER','SYSTEM','ANNOUNCEMENT'],default:'USER'}, attachments:[String],
  replyTo:{type:oid,ref:'Message'}, pinned:{type:Boolean,default:false}, pinnedBy:{type:oid,ref:'User'}, pinnedAt:Date, deletedAt:Date
}, t);
msgSchema.index({room:1,createdAt:-1});
export const Message = model('Message', msgSchema);
const notifSchema = new Schema({ recipient:{type:oid,ref:'User'}, type:String, title:String, body:String, relatedEntity:{kind:String,id:oid}, readAt:Date, channels:[String] }, t);
notifSchema.index({recipient:1,readAt:1,createdAt:-1});
export const Notification = model('Notification', notifSchema);
export const Wallet = model('Wallet', new Schema({ user:{type:oid,ref:'User',unique:true}, availableBalance:{type:Number,default:0} }, t));
export const WalletTransaction = model('WalletTransaction', new Schema({
  wallet:{type:oid,ref:'Wallet'}, user:{type:oid,ref:'User',index:true}, type:{type:String,enum:['CREDIT','DEBIT','REVERSAL']},
  amount:Number, reference:{type:String,unique:true}, description:String, relatedOrder:{type:oid,ref:'Order'}, status:{type:String,default:'COMPLETED'}
}, t));
export const Referral = model('Referral', new Schema({
  referrer:{type:oid,ref:'User'}, referredUser:{type:oid,ref:'User',unique:true}, referralCode:String,
  qualifyingOrder:{type:oid,ref:'Order'}, rewardAmount:Number, status:{type:String,enum:['PENDING','CREDITED','REVERSED'],default:'PENDING'}, creditedAt:Date
}, t));
export const CompensationRule = model('CompensationRule', new Schema({ moderator:{type:oid,ref:'User',index:true}, room:{type:oid,ref:'Room'}, compensationType:{type:String,enum:['PERCENTAGE','FIXED']}, rate:Number,
  calculationBasis:{type:String,enum:['PRODUCT_VALUE','PAID_ORDER_VALUE','FIXED_PER_ROOM']}, effectiveFrom:{type:Date,default:Date.now}, status:{type:String,enum:['ACTIVE','INACTIVE'],default:'ACTIVE'}, createdBy:{type:oid,ref:'User'} }, t));
const crSchema = new Schema({ user:{type:oid,ref:'User'}, room:{type:oid,ref:'Room'}, lastReadAt:Date }, t); crSchema.index({user:1,room:1},{unique:true});
export const ChatRead = model('ChatRead', crSchema);
// Shipping is billed separately from products: one invoice per confirmed order, set by the room's moderator, paid through its own verified Payment (kind SHIPPING).
export const ShippingInvoice = model('ShippingInvoice', new Schema({
  invoiceNumber:{type:String,unique:true}, room:{type:oid,ref:'Room',index:true}, order:{type:oid,ref:'Order',unique:true}, customer:{type:oid,ref:'User',index:true},
  amount:{type:Number,required:true}, status:{type:String,enum:['DRAFT','PUBLISHED','PAID','VOID'],default:'DRAFT'}, note:String, revision:{type:Number,default:0},
  publishedAt:Date, paidAt:Date, paymentReference:String, createdBy:{type:oid,ref:'User'}, lastEditedBy:{type:oid,ref:'User'} }, t));
export const ShippingFeeLog = model('ShippingFeeLog', new Schema({ invoice:{type:oid,ref:'ShippingInvoice',index:true}, order:{type:oid,ref:'Order'}, room:{type:oid,ref:'Room',index:true},
  action:String, previousAmount:Number, newAmount:Number, by:{type:oid,ref:'User'}, byRole:String, note:String }, { timestamps:{createdAt:'at',updatedAt:false} }));
export const Setting = model('Setting', new Schema({ key:{type:String,unique:true}, value:Schema.Types.Mixed }, t));
export const AuditLog = model('AuditLog', new Schema({
  actor:{type:oid,ref:'User'}, actorRole:String, action:String, entityType:String, entityId:oid, previousValues:Object, newValues:Object, metadata:Object
}, { timestamps:{createdAt:'timestamp',updatedAt:false} }));

// ---- Catalogue: categories -> products -> plans. Managed by admins; users can only choose from it, never type a price.
export const CatalogCategory = model('CatalogCategory', new Schema({ slug:{type:String,unique:true,required:true}, name:{type:String,required:true}, description:String, icon:String,
  kind:{type:String,enum:['PHYSICAL','SUBSCRIPTION'],default:'SUBSCRIPTION'}, logo:String, sortOrder:{type:Number,default:100}, active:{type:Boolean,default:true} }, t));
export const CatalogProduct = model('CatalogProduct', new Schema({ slug:{type:String,unique:true,required:true}, category:{type:String,index:true,required:true}, name:{type:String,required:true}, description:String, icon:String,
  website:String, logo:String, sortOrder:{type:Number,default:100}, active:{type:Boolean,default:true} }, t));
// officialPrice is the provider's own price in minor units (USD cents or NGN kobo). Naira is computed, never stored as the source of truth.
export const CatalogPlan = model('CatalogPlan', new Schema({ slug:{type:String,required:true}, product:{type:oid,ref:'CatalogProduct',index:true,required:true}, name:{type:String,required:true}, description:String, logo:String,
  planGroup:String, // plans of one product with the same planGroup are the same plan billed monthly / yearly etc.; the room creator picks the period
  currency:{type:String,enum:['USD','NGN'],required:true}, officialPrice:{type:Number,required:true,min:1}, billingPeriod:{type:String,enum:['MONTHLY','QUARTERLY','SEMI_ANNUAL','YEARLY','ONE_TIME'],default:'MONTHLY'}, durationMonths:{type:Number,default:1},
  minMembers:{type:Number,default:2}, maxMembers:{type:Number,default:10},
  groupEligible:{type:Boolean,default:false}, sharingNotes:String, // admin confirms the provider's terms allow group use before enabling
  priceVerified:{type:Boolean,default:false}, verifiedAt:Date, verifiedBy:{type:oid,ref:'User'}, sourceNote:String,
  sortOrder:{type:Number,default:100}, active:{type:Boolean,default:true} }, t));
// One row per member per subscription room. paidKobo counts ONLY verified payments (contribution part, fees excluded).
const contribSchema = new Schema({ room:{type:oid,ref:'Room',required:true}, member:{type:oid,ref:'User',required:true}, requiredKobo:{type:Number,required:true},
  paidKobo:{type:Number,default:0}, feePaidKobo:{type:Number,default:0}, unappliedKobo:{type:Number,default:0}, refundedKobo:{type:Number,default:0},
  status:{type:String,enum:['AWAITING_PAYMENT','PARTIALLY_PAID','FULLY_PAID','PAYMENT_FAILED','REFUNDED'],default:'AWAITING_PAYMENT'}, lastAttemptFailed:{type:Boolean,default:false},
  refundDue:{type:Boolean,default:false}, paidAt:Date, refundedAt:Date, refundReference:String, refundedBy:{type:oid,ref:'User'} }, t);
contribSchema.index({ room:1, member:1 }, { unique:true });
export const SubscriptionContribution = model('SubscriptionContribution', contribSchema);
