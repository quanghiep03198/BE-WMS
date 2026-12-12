USE syscloud_vn;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ts_dept] (
	[keyid]					INT				IDENTITY (1, 1) NOT NULL,
	[isactive]				CHAR (1)			NOT NULL,
	[created]				DATETIME			NOT NULL,
	[user_code_created]	NVARCHAR (20)	NULL,
	[user_name_created]	NVARCHAR (50)	NULL,
	[updated]				DATETIME			NULL,
	[user_code_updated]	NVARCHAR (20)	NULL,
	[user_name_updated]	NVARCHAR (50)	NULL,
	[dept_code]				NVARCHAR (20)	NOT NULL,
	[dept_barcode]			NVARCHAR (20)	NULL,
	[dept_name]				NVARCHAR (50)	NOT NULL,
	[dept_codeorg]			NVARCHAR (500)	NULL,
	[company_code]			NVARCHAR (20)	NOT NULL,
	[dept_codeupper]		NVARCHAR (20)	NOT NULL,
	[employee_codesuper]	NVARCHAR (20)	NULL,
	[seqno]					INT				NOT NULL,
	[dept_jobshift]		INT				NULL,
	[type_pmsdept]			NVARCHAR (20)	NULL,
	[iscancel]				BIT				NOT NULL,
	[dept_canceldate]		DATE				NULL,
	[issamelevel]			BIT				NOT NULL,
	[notice_email]			NVARCHAR (100)	NULL,
	[isactive_email]		BIT				NOT NULL,
	[notice_qq]				NVARCHAR (100)	NULL,
	[isactive_qq]			BIT				NOT NULL,
	[notice_wechat]		NVARCHAR (100)	NULL,
	[email_wechat]			NVARCHAR (100)	NULL,
	[isactive_wechat]		BIT				NOT NULL,
	[notice_skype]			NVARCHAR (100)	NULL,
	[isactive_skype]		BIT				NOT NULL,
	[notice_line]			NVARCHAR (100)	NULL,
	[isactive_line]		BIT				NOT NULL,
	[remark]					NTEXT				NULL,
	[templink]				NVARCHAR (20)	NULL,
	[tempbomlink]			NVARCHAR (20)	NULL,
	[dept_process]			NVARCHAR (100)	NULL,
	[dept_prodrate]		INT				NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];