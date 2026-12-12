USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_defective_goods] (
	[keyid]						INT				IDENTITY (1, 1) NOT NULL,
	[user_code_created]		NVARCHAR (50)	NULL,
	[user_name_created]		NVARCHAR (50)	NULL,
	[user_code_updated]		NVARCHAR (50)	NULL,
	[user_name_updated]		NVARCHAR (50)	NULL,
	[created]					DATETIME			NULL,
	[updated]					DATETIME			NULL,
	[isactive]					VARCHAR (1)		NOT NULL,
	[remark]						NVARCHAR (255)	NULL,
	[epc]							NVARCHAR (30)	NOT NULL,
	[ri_cancel]					BIT				NOT NULL,
	[ri_type]					NVARCHAR (10)	NOT NULL,
	[sewing_line]				NVARCHAR (50)	NULL,
	[assembly_line]			NVARCHAR (50)	NULL,
	[brand_name]				NVARCHAR (30)	NOT NULL,
	[mo_no]						NVARCHAR (20)	NULL,
	[po]							NVARCHAR (20)	NULL,
	[cust_shoes_style]		NVARCHAR (100)	NOT NULL,
	[factory_shoes_style]	NVARCHAR (50)	NOT NULL,
	[color_sn]					NVARCHAR (10)	NOT NULL,
	[size_code]					NVARCHAR (5)	NOT NULL,
	[defective_category]		NVARCHAR (2)	NOT NULL,
	[shoe_source]				NVARCHAR (1)	NOT NULL,
	[defective_location]		NVARCHAR (1)	NOT NULL,
	[defective_description]	NVARCHAR (MAX)	NULL,
	[inbound_date]				DATETIME			NULL,
	[storage_location]		NVARCHAR (10)	NULL,
	[outbound_date]			DATETIME			NULL,
	[outbound_purpose]		NVARCHAR (20)	NULL,
	[unit]						NVARCHAR (5)	NOT NULL,
	[sync_id]					NVARCHAR (50)	NULL,
	CONSTRAINT [PK_dv_defective_goods] PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_defective_goods]
	ADD CONSTRAINT [DF_3b28ddb9202df9b33df1dacb8dd] DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_defective_goods]
	ADD CONSTRAINT [DF_505737297d94fb072e03e19bfcb] DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_defective_goods]
	ADD CONSTRAINT [DF_0307fb0f784b96c1a1f98df3836] DEFAULT ((0)) FOR [ri_cancel];


GO
ALTER TABLE [dbo].[dv_defective_goods]
	ADD CONSTRAINT [DF_73640652e18f55c99f72d1cb5a2] DEFAULT ('A') FOR [shoe_source];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH CHECK
	ADD CONSTRAINT [CHK_0539f71eff0bbe5e15dc3f7d73_ENUM] CHECK (([defective_category] = 'RD'
																						OR [defective_category] = 'C'
																						OR [defective_category] = 'B'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_0539f71eff0bbe5e15dc3f7d73_ENUM];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH CHECK
	ADD CONSTRAINT [CHK_4544e6e3ee29ec03423d81b584_ENUM] CHECK (([ri_type] = 'manually'
																						OR [ri_type] = 'usb'
																						OR [ri_type] = 'uhf'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_4544e6e3ee29ec03423d81b584_ENUM];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH NOCHECK
	ADD CONSTRAINT [CHK_5880bb35df96e94e55a3834865_ENUM] CHECK (([outbound_purpose] = 'RUIN'
																						OR [outbound_purpose] = 'LAB'
																						OR [outbound_purpose] = 'SHIPPING'
																						OR [outbound_purpose] = 'B_TO_C'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_5880bb35df96e94e55a3834865_ENUM];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH CHECK
	ADD CONSTRAINT [CHK_77f4714345938ca362666183f0_ENUM] CHECK (([defective_location] = 'D'
																						OR [defective_location] = 'C'
																						OR [defective_location] = 'B'
																						OR [defective_location] = 'A'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_77f4714345938ca362666183f0_ENUM];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH CHECK
	ADD CONSTRAINT [CHK_8831377fa4d7aa5aa703eaaffc_ENUM] CHECK (([shoe_source] = 'D'
																						OR [shoe_source] = 'C'
																						OR [shoe_source] = 'B'
																						OR [shoe_source] = 'A'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_8831377fa4d7aa5aa703eaaffc_ENUM];


GO
ALTER TABLE [dbo].[dv_defective_goods] WITH CHECK
	ADD CONSTRAINT [CHK_e208d6f2230734f332598a224a_ENUM] CHECK (([unit] = 'pcs'
																						OR [unit] = 'prs'));


GO
ALTER TABLE [dbo].[dv_defective_goods] CHECK CONSTRAINT [CHK_e208d6f2230734f332598a224a_ENUM];